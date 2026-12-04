// One ConversationRelay call: turns Twilio's WebSocket messages into dialogue turns and streams the reply back.
// Message reference: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
import { Dialogue } from './dialogue.js'
import { buildMessages, checkSentence, splitSentences } from './llm.js'
import { redact } from './redact.js'

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) }
const TEMPLATE_ONLY = new Set(['goodbye', 'nudge', 'repeat'])
const lastSentence = (s) => splitSentences(`${s} `).done.at(-1) ?? s

export class RelaySession {
  constructor({ send, llm = null, clock = realClock, log = () => {}, limits = {} }) {
    this.send = send
    this.llm = llm
    this.clock = clock
    this.log = log
    this.limits = { firstTokenMs: 2500, silenceMs: 12000, maxCallMs: 6 * 60 * 1000, wordsPerSec: 2.6, ...limits }
    this.dialogue = new Dialogue()
    this.turnId = 0
    this.abort = null
    this.timers = {}
    this.started = false
    this.ended = false
    this.closed = false
    this.metrics = { turns: 0, interrupts: 0, fallbacks: 0, firstTokenMs: [], verdict: null, patterns: [] }
  }

  setSend(send) { this.send = send }

  // Returns at once; the reply streams in the background so a barge-in can cancel it.
  handle(msg) {
    switch (msg?.type) {
      case 'setup':
        if (this.started) { this.log({ event: 'reconnect', attempt: msg.reconnectAttempt ?? null }); return }
        this.started = true
        this.startedAt = this.clock.now()
        this.#timer('max', this.limits.maxCallMs, () => this.#turn(() => this.dialogue.timeUp()))
        this.#armSilence(8000)
        this.log({ event: 'setup', direction: msg.direction ?? null })
        return
      case 'prompt':
        if (msg.last === false) return
        this.#turn(() => this.dialogue.turn(msg.voicePrompt ?? ''))
        return
      case 'interrupt':
        this.metrics.interrupts += 1
        this.#cancel()
        this.dialogue.interrupted(msg.utteranceUntilInterrupt ?? '')
        this.#armSilence(0)
        return
      case 'dtmf':
        if (msg.digit === '1') this.#turn(() => this.dialogue.repeat())
        else if (msg.digit === '0') this.#turn(() => this.dialogue.bye())
        return
      case 'error':
        this.log({ event: 'relay_error', description: redact(msg.description ?? '') })
        return
      default:
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.#cancel()
    for (const t of Object.values(this.timers)) this.clock.clearTimeout(t)
    const ms = [...this.metrics.firstTokenMs].sort((a, b) => a - b)
    this.log({
      event: 'call_end', durationS: Math.round((this.clock.now() - (this.startedAt ?? this.clock.now())) / 1000),
      turns: this.metrics.turns, interrupts: this.metrics.interrupts, fallbacks: this.metrics.fallbacks,
      firstTokenMedianMs: ms[ms.length >> 1] ?? null, firstTokenMaxMs: ms.at(-1) ?? null,
      verdict: this.metrics.verdict, patterns: this.metrics.patterns,
    })
  }

  #turn(makeReply) {
    if (this.ended || this.closed) return
    this.#run(makeReply).catch((e) => this.log({ event: 'turn_error', message: String(e?.message ?? e) }))
  }

  async #run(makeReply) {
    this.#cancel()
    this.#clear('silence')
    const id = ++this.turnId
    const ctrl = (this.abort = new AbortController())
    const reply = makeReply()
    this.metrics.turns += 1
    if (reply.verdict) this.metrics.verdict = reply.verdict
    if (reply.pattern && !this.metrics.patterns.includes(reply.pattern)) this.metrics.patterns.push(reply.pattern)

    const spoken = []
    const say = (text) => {
      if (id !== this.turnId) return
      spoken.push(text)
      this.send({ type: 'text', token: `${text} `, last: false, interruptible: true, preemptible: true })
    }
    if (reply.lead) say(reply.lead)
    const before = spoken.length
    let failed = null
    if (this.llm && !TEMPLATE_ONLY.has(reply.kind)) failed = await this.#generate(reply, ctrl.signal, id, say)
    if (id !== this.turnId) return
    if (spoken.length === before) {
      if (failed) this.metrics.fallbacks += 1
      say(reply.say)
    } else if (failed) {
      this.metrics.fallbacks += 1
      say(lastSentence(reply.say))
    }
    this.send({ type: 'text', token: '', last: true, interruptible: true, preemptible: true })
    this.abort = null
    const text = spoken.join(' ')
    if (reply.kind !== 'repeat') this.dialogue.spoken(text)
    const speechMs = (text.split(/\s+/).length / this.limits.wordsPerSec) * 1000 + 800
    if (reply.end) {
      this.ended = true
      this.#timer('end', speechMs, () => this.send({ type: 'end', handoffData: JSON.stringify({ reason: reply.kind }) }))
    } else this.#armSilence(speechMs)
  }

  // Streams the model's wording sentence by sentence. Returns null on success or the failure reason.
  async #generate(reply, signal, id, say) {
    const messages = buildMessages(this.dialogue.history.slice(0, -1), reply.brief)
    const t0 = this.clock.now()
    let timer
    const timeout = new Promise((r) => { timer = this.clock.setTimeout(() => r('timeout'), this.limits.firstTokenMs) })
    let first = true, buf = ''
    try {
      const it = this.llm(messages, signal)[Symbol.asyncIterator]()
      for (;;) {
        const res = first ? await Promise.race([it.next(), timeout]) : await it.next()
        if (res === 'timeout') { this.abort?.abort(); return 'timeout' }
        if (id !== this.turnId) return 'cancelled'
        if (res.done) break
        if (first) { first = false; this.clock.clearTimeout(timer); this.metrics.firstTokenMs.push(this.clock.now() - t0) }
        buf += res.value
        const { done, rest } = splitSentences(buf)
        buf = rest
        for (const s of done) {
          const ok = checkSentence(s)
          if (ok === null) { this.abort?.abort(); return 'filtered' }
          say(ok)
        }
      }
      if (buf.trim()) {
        const ok = checkSentence(buf)
        if (ok === null) return 'filtered'
        say(ok)
      }
      return null
    } catch {
      return 'error'
    } finally {
      this.clock.clearTimeout(timer)
    }
  }

  #cancel() {
    this.turnId += 1
    this.abort?.abort()
    this.abort = null
  }

  #armSilence(afterMs) {
    this.#timer('silence', afterMs + this.limits.silenceMs, () => this.#turn(() => this.dialogue.nudge()))
  }

  #timer(name, ms, fn) {
    this.#clear(name)
    this.timers[name] = this.clock.setTimeout(fn, ms)
  }

  #clear(name) {
    if (this.timers[name] !== undefined) this.clock.clearTimeout(this.timers[name])
    delete this.timers[name]
  }
}

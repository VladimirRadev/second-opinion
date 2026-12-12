// One ConversationRelay call: turns Twilio's WebSocket messages into dialogue turns and streams the reply back.
// Message reference: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
import { Dialogue } from './dialogue.js'
import { buildMessages, checkSentence, grounded, splitSentences } from './llm.js'
import { redact } from './redact.js'
import { detectSignals, DECISIVE } from './patterns.js'

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) }
// Verdicts and goodbyes are spoken word for word: the advice a caller acts on is never improvised by a model.
const TEMPLATE_ONLY = new Set(['verdict', 'info', 'goodbye', 'nudge', 'repeat'])
// Spoken at once while the model is still listening to the caller's words, so the line never sounds dead.
const FILLERS = ['Okay.', 'I see.', 'Alright.', 'Okay, thank you.']
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : null)
const lastSentence = (s) => splitSentences(`${s} `).done.at(-1) ?? s

export class RelaySession {
  // nlu(question, text) -> signal names; emit(event) feeds the optional live view (redacted text only).
  constructor({ send, llm = null, nlu = null, emit = () => {}, clock = realClock, log = () => {}, limits = {} }) {
    this.send = send
    this.llm = llm
    this.nlu = nlu
    this.emit = emit
    this.clock = clock
    this.log = log
    this.limits = { firstTokenMs: 1200, nluMs: 1000, silenceMs: 12000, greetingMs: 13000, maxCallMs: 4 * 60 * 1000, wordsPerSec: 2.6, ...limits }
    this.dialogue = new Dialogue()
    this.turnId = 0
    this.abort = null
    this.timers = {}
    this.started = false
    this.ended = false
    this.closed = false
    this.heard = [] // final prompts not yet answered; a newer prompt joins them into one caller turn
    this.metrics = { turns: 0, interrupts: 0, fallbacks: 0, firstTokenMs: [], replyMs: [], verdict: null, patterns: [] }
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
        // The greeting (32 words, about 12 s at 2.6 words/s) is spoken after setup: silence counts from its end.
        this.#armSilence(this.limits.greetingMs)
        this.log({ event: 'setup', direction: msg.direction ?? null })
        return
      case 'prompt': {
        if (msg.last === false) return
        this.heard.push(msg.voicePrompt ?? '')
        if (this.dialogue.isOpening(this.heard.join(' '))) { this.#armSilence(0); return }
        this.#turn(async (signal, filler) => {
          const text = this.heard.join(' ')
          const extra = await this.#understand(text, signal, filler)
          if (signal.aborted) return null
          this.heard = []
          const reply = this.dialogue.turn(text, extra)
          this.emit({ type: 'caller', text: this.dialogue.history.findLast((h) => h.role === 'user')?.content ?? '', signals: [...this.dialogue.signals], fromModel: extra })
          return reply
        }, this.clock.now())
        return
      }
      case 'interrupt':
        this.metrics.interrupts += 1
        this.#cancel()
        this.dialogue.interrupted(msg.utteranceUntilInterrupt ?? '')
        this.emit({ type: 'interrupt', heard: redact(msg.utteranceUntilInterrupt ?? '') })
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
      nluMedianMs: median(this.metrics.nluMs ?? []), nluMisses: this.metrics.nluMisses ?? 0, replyMedianMs: median(this.metrics.replyMs), replyMaxMs: Math.max(...this.metrics.replyMs, 0) || null,
      verdict: this.metrics.verdict, patterns: this.metrics.patterns,
    })
  }

  #turn(makeReply, at) {
    if (this.ended || this.closed) return
    this.#run(makeReply, at).catch((e) => this.log({ event: 'turn_error', message: String(e?.message ?? e) }))
  }

  // The model's labels for the caller's words, or none if it is off, slow, failing, or the turn was cancelled.
  async #understand(text, signal, filler) {
    const late = () => { const l = this.late ?? []; this.late = []; return l }
    if (!this.nlu || !text.trim() || this.dialogue.wouldEnd(text)) return late()
    // A red flag the keyword rules already heard is answered at once: the protective sentence should not wait for the model.
    if ([...detectSignals(redact(text))].some((s) => DECISIVE.includes(s))) return late()
    filler(FILLERS[this.metrics.turns % FILLERS.length])
    const t0 = this.clock.now()
    let timer
    // The first story carries most of the facts, so it gets the most time; after the verdict the model only looks for
    // "I already paid" or a new story, so it gets less.
    const first = !this.dialogue.history.some((h) => h.role === 'user')
    const budget = this.dialogue.phase === 'wrap' ? Math.min(700, this.limits.nluMs) : first ? this.limits.nluMs * 1.3 : this.limits.nluMs
    const timeout = new Promise((r) => { timer = this.clock.setTimeout(() => r(null), budget) })
    const aborted = new Promise((r) => signal.addEventListener('abort', () => r(null), { once: true }))
    const question = this.dialogue.history.findLast((h) => h.role === 'assistant')?.content ?? 'Who called you, and what did they want?'
    try {
      const asked = this.nlu(question, redact(text)).catch((e) => { this.log({ event: 'nlu_error', message: String(e?.message ?? e).slice(0, 160) }); return null })
      const labels = await Promise.race([asked, timeout, aborted])
      if (labels === null && !signal.aborted) {
        this.metrics.nluMisses = (this.metrics.nluMisses ?? 0) + 1
        // Too late for this answer, not too late for the call: labels that arrive later join the next turn.
        asked.then((late) => { if (late?.length) this.late = [...(this.late ?? []), ...late] })
      }
      this.metrics.nluMs = [...(this.metrics.nluMs ?? []), this.clock.now() - t0]
      const extra = [...(this.late ?? []), ...(labels ?? [])]
      this.late = []
      return extra
    } finally {
      this.clock.clearTimeout(timer)
    }
  }

  // `at`: when the caller's words arrived; replyMs measures from there to the first words of the answer (not the filler).
  async #run(makeReply, at) {
    this.#cancel()
    this.#clear('silence')
    const id = ++this.turnId
    const ctrl = (this.abort = new AbortController())
    const spoken = []
    let answerMs = null
    const say = (text, filler = false) => {
      if (id !== this.turnId) return
      if (!filler && answerMs === null && at !== undefined) this.metrics.replyMs.push((answerMs = this.clock.now() - at))
      spoken.push(text)
      this.send({ type: 'text', token: `${text} `, last: false, interruptible: true, preemptible: true })
    }
    const reply = await makeReply(ctrl.signal, (text) => say(text, true))
    if (!reply || id !== this.turnId) return
    this.metrics.turns += 1
    if (reply.verdict) this.metrics.verdict = reply.verdict
    if (reply.pattern && !this.metrics.patterns.includes(reply.pattern)) this.metrics.patterns.push(reply.pattern)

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
    this.emit({ type: 'agent', text, kind: reply.kind, verdict: reply.verdict ?? null, pattern: reply.pattern ?? null, replyMs: answerMs })
    const speechMs = (text.split(/\s+/).length / this.limits.wordsPerSec) * 1000 + 800
    if (reply.end) {
      this.ended = true
      this.#timer('end', speechMs, () => { this.send({ type: 'end', handoffData: JSON.stringify({ reason: reply.kind }) }); this.emit({ type: 'end' }) })
    } else this.#armSilence(speechMs)
  }

  // Streams the model's wording sentence by sentence. Returns null on success or the failure reason.
  async #generate(reply, signal, id, say) {
    const messages = buildMessages(this.dialogue.history.slice(0, -1), reply.brief)
    const t0 = this.clock.now()
    let timer
    const timeout = new Promise((r) => { timer = this.clock.setTimeout(() => r('timeout'), this.limits.firstTokenMs) })
    let first = true, buf = ''
    const sources = [...this.dialogue.history.filter((h) => h.role === 'user').map((h) => h.content), reply.say, JSON.stringify(reply.brief)].join(' ')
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
          if (ok === null || !grounded(ok, sources)) { this.abort?.abort(); return 'filtered' }
          say(ok)
        }
      }
      if (buf.trim()) {
        const ok = checkSentence(buf)
        if (ok === null || !grounded(ok, sources)) return 'filtered'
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

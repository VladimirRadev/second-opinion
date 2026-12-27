// One ConversationRelay call: turns Twilio's WebSocket messages into dialogue turns and streams the reply back.
// Message reference: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
import { CANNOT_JOIN, Dialogue, IF_ALONE, IF_GONE, JOIN_GREETING, LEAVING, LOST_MODEL, isGone, isStory } from './dialogue.js'
import { Listener } from './join.js'
import { buildMessages, checkSentence, grounded, splitSentences } from './llm.js'
import { redact } from './redact.js'
import { detectSignals, DECISIVE } from './patterns.js'

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) }
// Verdicts and goodbyes are spoken word for word: the advice a caller acts on is never improvised by a model.
const TEMPLATE_ONLY = new Set(['verdict', 'info', 'goodbye', 'nudge', 'repeat'])
// Spoken at once while the model is still listening to the caller's words, so the line never sounds dead.
const FILLERS = ['Okay.', 'I see.', 'Alright.', 'Okay, thank you.']
// A merged call: transcripts word by word, words and keys count while the line itself speaks, and nobody can talk a warning down.
const JOIN_CONFIG = { type: 'config', language: { code: 'en-US', speechModel: 'flux' }, session: { partialPrompts: true, reportInputDuringAgentSpeech: 'any', interruptible: 'none' } }
const SOLO_CONFIG = { type: 'config', session: { partialPrompts: false, reportInputDuringAgentSpeech: 'dtmf', interruptible: 'speech' } }
const words = (s) => s.split(/\s+/).filter(Boolean).length
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : null)
const lastSentence = (s) => splitSentences(`${s} `).done.at(-1) ?? s

export class RelaySession {
  // nlu(question, text) -> signal names; emit(event) feeds the optional live view (redacted text only).
  // mode: 'solo' = one person asks for advice; 'join' = part of a call between two people; 'door' = a phone caller, until the first words.
  // ask(text) -> what one person asks the other for, or null: the model's part of the join mode.
  // ready() -> whether that part answers right now; without it the line does not join a call.
  constructor({ send, llm = null, nlu = null, ask = null, ready = async () => true, mode = 'solo', emit = () => {}, clock = realClock, log = () => {}, limits = {} }) {
    this.send = send
    this.llm = llm
    this.nlu = nlu
    this.ask = ask
    this.ready = ready
    this.mode = mode
    this.emit = emit
    this.clock = clock
    this.log = log
    // modelMs: no answer for so long means the model is gone. The slowest of 438 answers in the blind test took 8.1 s, in an honest
    // call: a shorter limit would have spoken up there. Errors, the usual way to fail, do not wait for it.
    this.limits = { modelMs: 9000, firstTokenMs: 1200, nluMs: 1000, silenceMs: 12000, greetingMs: 13000, doorMs: 12500, hintMs: 5000, answerMs: 8000, maxCallMs: 4 * 60 * 1000, wordsPerSec: 2.6, ...limits }
    this.dialogue = new Dialogue()
    this.listener = new Listener(() => this.clock.now())
    this.turnId = 0
    this.abort = null
    this.timers = {}
    this.started = false
    this.ended = false
    this.closed = false
    this.misses = 0 // failed answers of the model in a row, in a merged call
    this.before = [] // heard before the line joined
    this.joined = mode === 'join' // was ever part of a merged call
    this.announcedAt = this.joined ? this.clock.now() : null // no announcement, no question to the model
    this.heard = [] // final prompts not yet answered; a newer prompt joins them into one caller turn
    this.metrics = { turns: 0, interrupts: 0, fallbacks: 0, firstTokenMs: [], replyMs: [], verdict: null, patterns: [] }
  }

  // Returns at once; the reply streams in the background so a barge-in can cancel it.
  handle(msg) {
    // Words without a setup message: this object was restarted in the middle of a call.
    if (!this.started && msg?.type === 'prompt') this.handle({ type: 'setup', connectionType: 'reconnect' })
    switch (msg?.type) {
      case 'setup':
        if (this.started) { this.log({ event: 'reconnect', attempt: msg.reconnectAttempt ?? null }); return }
        this.started = true
        this.startedAt = this.clock.now()
        this.#timer('max', this.limits.maxCallMs, () => (this.mode === 'join' ? this.#leave(LEAVING, 'goodbye') : this.#turn(() => this.dialogue.timeUp())))
        // The greeting (32 words, about 12 s at 2.6 words/s) is spoken after setup: silence counts from its end.
        if (this.mode === 'solo') this.#armSilence(this.limits.greetingMs)
        // The door greeting takes about 8 s. No key by a moment after it: the line joins the call. After a restart nobody knows who
        // is on the call, so it counts as merged at once.
        if (msg.connectionType === 'reconnect') this.limits.doorMs = 0
        if (this.mode === 'door') this.#timer('door', this.limits.doorMs, () => this.#join())
        this.log({ event: 'setup', direction: msg.direction ?? null, mode: this.mode })
        return
      case 'prompt': {
        const said = msg.voicePrompt ?? ''
        if (this.mode === 'join') { this.#listen(said, msg.last !== false); return }
        if (msg.last === false) return
        if (this.mode === 'door') {
          this.before.push(said)
          // "Okay", "one second": perhaps the caller, still looking for the merge button. Announcing us now would miss the stranger.
          if (words(this.before.join(' ')) > 3) this.#join()
          return
        }
        // Key 1 proves nothing about the others on a merged call: a request is still stopped, then the conversation goes on.
        const warning = this.joined && !this.ended ? this.listener.hear(said, true) : null
        if (warning) this.#warn(warning, this.clock.now(), 'rules')
        this.heard.push(said)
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
        // Right after key 1 it means the greeting that the key cut off, not our answer (seen on a real call, 25 Dec 2026).
        if (this.mode !== 'solo' || this.ended || this.clock.now() - this.aloneAt < 1000) return
        this.metrics.interrupts += 1
        this.#cancel()
        this.dialogue.interrupted(msg.utteranceUntilInterrupt ?? '')
        this.emit({ type: 'interrupt', heard: redact(msg.utteranceUntilInterrupt ?? '') })
        this.#armSilence(0)
        return
      case 'dtmf':
        if (this.ended) return
        if (msg.digit === '1') { if (this.mode === 'solo') this.#turn(() => this.dialogue.repeat()); else this.#alone() }
        else if (msg.digit === '0' && this.mode === 'solo' && !this.joined) this.#turn(() => this.dialogue.bye())
        return
      case 'error':
        this.log({ event: 'relay_error', description: redact(msg.description ?? '') })
        // Without its settings the line hears only finished turns, and nothing while it speaks: then it may not claim to listen.
        if (this.mode === 'join' && this.clock.now() - this.configAt < 5000) this.#leave(CANNOT_JOIN, 'refusal')
        return
      default:
    }
  }

  // From here on two people talk and the line only listens, until something is asked for that no honest caller asks for.
  // It says so only when the model answers; else it says that it cannot help, and leaves.
  async #join() {
    this.#clear('door'); this.#clear('silence')
    this.mode = 'join'; this.joined = true
    this.configAt = this.clock.now()
    this.send(JOIN_CONFIG)
    this.joinedInSilence = this.limits.doorMs > 0 && words(this.before.join(' ')) <= 3
    for (const said of this.before) this.#listen(said, true)
    const ok = await Promise.race([this.ready().catch((e) => this.#askError(e)), new Promise((r) => this.#timer('ready', this.limits.modelMs, r))])
    this.#clear('ready')
    if (this.closed || this.ended || this.mode !== 'join') return
    if (ok !== true) { this.log({ event: 'join_refused' }); this.#leave(CANNOT_JOIN, 'refusal'); return }
    this.announcedAt = this.clock.now()
    this.#speak(JOIN_GREETING, 'greeting')
    this.#askModel(true)
  }

  // Said to the end by nobody's leave, then the line hangs up.
  #leave(text, kind) {
    if (this.ended || this.closed) return
    this.#speak(text, kind)
    this.#endAfter(text, kind)
  }

  #askError(e) { this.log({ event: 'ask_error', message: String(e?.message ?? e).slice(0, 160) }) }

  // The rules go on alone, but nobody may believe that the line still hears everything. Said once in a call.
  #lostModel() {
    if (this.lost || this.closed || this.ended || this.mode !== 'join') return
    this.lost = true
    this.log({ event: 'model_lost' })
    this.#speak(LOST_MODEL, 'notice')
  }

  // Key 1, and only the key: one person asks for advice.
  #alone() {
    this.#clear('door'); this.#clear('hint')
    if (!this.joined) for (const said of this.before) this.listener.hear(said, true)
    this.mode = 'solo'; this.aloneAt = this.clock.now()
    this.send(SOLO_CONFIG)
    // A "code" that was only mentioned (the gate code) is no sign of a scam: without a warning the person tells the story first.
    this.#turn(() => this.dialogue.afterJoin(this.listener.warned.size ? this.listener.signals : []), this.clock.now())
  }

  #listen(text, last) {
    if (this.ended || this.closed) return
    const at = this.clock.now()
    this.#clear('hint')
    const known = this.listener.signals.size
    const warning = this.listener.hear(text, last)
    if (last || this.listener.signals.size > known) this.emit({ type: 'heard', text: redact(text), last, signals: [...this.listener.signals] })
    if (warning) this.#warn(warning, at, 'rules')
    if (this.announcedAt === null) return
    const sentence = words(text) > 3 && (last || /[.?!]$/.test(text))
    // Announced into silence, or no answer for long: whoever speaks now may not have heard it. Decided at the first sentence
    // spoken after it. Text comes a second or two after the voice (1.5 s in a test call): so early, somebody was there before us.
    if (sentence && at - this.announcedAt < 2000) this.joinedInSilence = false
    else if (sentence) this.again ??= this.joinedInSilence || at - this.announcedAt > this.#speechMs(JOIN_GREETING) + this.limits.answerMs
    if (!warning) {
      if (sentence && this.again && !this.lost) { this.again = false; this.#speak(JOIN_GREETING, 'greeting') }
      this.#askModel(last)
    }
    if (last) this.#hint(text)
  }

  // Told once each: words alone never prove that somebody is alone, the key does.
  #hint(text) {
    if (isGone(text)) { if (!this.toldGone) { this.toldGone = true; this.#speak(IF_GONE, 'hint') } }
    else if (isStory(text) && !this.toldAlone) this.#timer('hint', this.limits.hintMs, () => { if (this.mode === 'join' && !this.ended) { this.toldAlone = true; this.#speak(IF_ALONE, 'hint') } })
  }

  // The model reads along at the end of every sentence, one question at a time. It never chooses words: only which fixed warning fits.
  #askModel(last) {
    const text = this.listener.tail()
    // "He hung up." asks for nothing, but the model would find the old request before it again, and the person has to hear about the key.
    if (isGone(lastSentence(text)) && words(lastSentence(text)) < 5) return
    if (!this.ask || this.ended || this.mode !== 'join' || text === this.askedOf || text.split(' ').length < 6 || !(last || /[.?!]$/.test(text))) return
    if (this.asking) { this.askAgain = last || this.askAgain; return }
    this.asking = true; this.askedOf = text
    const at = this.clock.now()
    this.#timer('model', this.limits.modelMs, () => this.#lostModel())
    this.ask(text).then((kind) => {
      this.misses = 0
      this.metrics.nluMs = [...(this.metrics.nluMs ?? []), this.clock.now() - at]
      const warning = kind && !this.closed && !this.ended ? this.listener.warnIfHeard(kind) : null
      if (warning) this.#warn(warning, at, 'model')
    }).catch((e) => {
      this.#askError(e)
      this.askAgain = false; this.askedOf = null
      // One failure may be a hiccup: ask again a second later. Two in a row: the model is gone.
      if (++this.misses > 1) this.#lostModel()
      else this.#timer('again', 1000, () => this.#askModel(true))
    }).finally(() => {
      this.#clear('model')
      this.asking = false
      if (this.askAgain && !this.closed) { this.askAgain = false; this.#askModel(true) }
    })
  }

  #warn({ kind, say }, at, by) {
    const a = this.listener.assess()
    this.metrics.turns += 1; this.metrics.warnings = [...(this.metrics.warnings ?? []), `${kind}:${by}`]
    this.metrics.verdict = a.verdict
    this.#speak(say, 'warning', { warned: kind, by, replyMs: this.clock.now() - at })
  }

  // Said whole and to the end, over whoever is talking.
  #speak(text, kind, extra = {}) {
    this.send({ type: 'text', token: text, last: true, interruptible: false, preemptible: kind !== 'warning' })
    this.emit({ type: 'agent', text, kind, ...extra })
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
      verdict: this.metrics.verdict, patterns: this.metrics.patterns, ...(this.metrics.warnings ? { warnings: this.metrics.warnings } : {}),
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
    let answerMs = null, interruptible = true
    const say = (text, filler = false) => {
      if (id !== this.turnId) return
      if (!filler && answerMs === null && at !== undefined) this.metrics.replyMs.push((answerMs = this.clock.now() - at))
      spoken.push(text)
      this.send({ type: 'text', token: `${text} `, last: false, interruptible, preemptible: true })
    }
    const reply = await makeReply(ctrl.signal, (text) => say(text, true))
    if (!reply || id !== this.turnId) return
    if (reply.end) interruptible = false // a goodbye carries the safe step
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
    this.send({ type: 'text', token: '', last: true, interruptible, preemptible: true })
    this.abort = null
    const text = spoken.join(' ')
    if (reply.kind !== 'repeat') this.dialogue.spoken(text)
    this.emit({ type: 'agent', text, kind: reply.kind, verdict: reply.verdict ?? null, pattern: reply.pattern ?? null, replyMs: answerMs })
    if (reply.end) this.#endAfter(text, reply.kind)
    else this.#armSilence(this.#speechMs(text))
  }

  #speechMs(text) { return (text.split(/\s+/).length / this.limits.wordsPerSec) * 1000 + 800 }

  #endAfter(text, reason) {
    this.ended = true
    this.#timer('end', this.#speechMs(text), () => { this.send({ type: 'end', handoffData: JSON.stringify({ reason }) }); this.emit({ type: 'end' }) })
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

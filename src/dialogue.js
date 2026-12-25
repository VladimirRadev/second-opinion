// Deterministic dialogue engine: decides WHAT to say each turn. The language model only phrases it.
import { redact } from './redact.js'
import { detectSignals, assess, GENERIC, CALLER_ID_NOTE, PAYMENT } from './patterns.js'

const YES = /^\s*(?:yes|yeah|yep|yup|they did|he did|she did|correct|right|uh-huh|sure|i think so|exactly)\b/i
const NO = /^\s*(?:no|nope|nah|they didn'?t|he didn'?t|she didn'?t|not really|i don'?t think so|never)\b/i
const END = /\b(?:bye|goodbye|that'?s all|that'?s it|that is (?:all|it)|nothing else|i'?m done|no,? thanks?(?: you)?)\b/i
const HELLO = /^\s*(?:hi|hello|hey|hi there|hello there|yes|yeah|okay|ok|um+|uh+)[\s.,!?]*$/i
const ACKS = ['Okay.', 'I see.', 'Thanks, that helps.', 'Got it.']
const CLOSING = 'Is there anything else about that call you want to check?'
const SENSITIVE_LEAD = "Please don't read me any codes or card numbers. I don't need them, and no one else does either."
const DANGER_LEAD = 'If anyone is in danger, hang up and call your local emergency number now.'
const REPORT = 'You can report it at report fraud dot F T C dot gov. If you lost money or shared any details, call your bank first, on the number on your card.'
const PROTECT = {
  asked_code: "Stop there: please don't share that code with anyone.",
  asked_card: "Please don't give your card details to anyone who called you.",
  asked_remote: "Please don't install anything they asked for.",
  safe_account: "Please don't move or send any money yet.",
  pay_giftcard: "Please don't send any money yet.",
  pay_cash_courier: "Please don't send any money yet.",
}
// Phone callers may be alone, or may have the stranger on their other line. The line never guesses which: a key says it.
export const DOOR_GREETING = 'This is Second Opinion, an automated helper. If the caller is still on your other line, press merge calls now. If you are alone, press one.'
export const IF_ALONE = 'If you are alone with me, press one.'
export const IF_GONE = 'If they are gone, press one and we talk about it.'
// Said to everybody as soon as the line is part of the other call: who we are, that all can hear us, and the question a scammer dislikes.
export const JOIN_GREETING = 'Hello. This is Second Opinion, an automated helper. Everybody on this call can hear me, and I record nothing. Which company are you calling from?'
const SAFE_RULE = 'Do not read out any code and do not pay anything on this call. Hang up and call your bank on the number on your card.'
// Instead of the greeting, when the model does not answer: on its own the rules missed 12 of 14 scam calls (bench/join).
export const CANNOT_JOIN = `This is Second Opinion, an automated helper. I cannot check this call right now, so I am leaving it. ${SAFE_RULE}`
// When the model stops answering during the call.
export const LOST_MODEL = `I can no longer check this call well, so do not rely on me. ${SAFE_RULE}`
// The four-minute limit of a merged call: the two others go on without us.
export const LEAVING = 'Second Opinion has to leave this call now. Remember: no honest caller asks for a code, a card number or gift cards. You can always hang up and call back on a number you trust. Goodbye.'
// Our own connection to Twilio broke: said by the webhook, in Twilio's voice, before the line hangs up.
export const FAILED = `This is Second Opinion. My connection has failed, so I can no longer check this call and I am leaving it. ${SAFE_RULE}`
// The other side is gone. Anybody in a merged call can say so: it only makes the line mention the key.
const GONE = /\b(?:(?:they|he|she|the (?:caller|other side)) (?:just |already |have |has )*hung up|hung up on me|(?:they'?re|he'?s|she'?s|they are|he is|she is) gone(?=\s*(?:[.,!?]|$)))/i
// A stranger who sells a couch says "just me", so that is not enough.
const ALONE_WITH_US = /\b(?:it(?:'s| is) just me|i(?:'m| am) alone)\b/i
const ALONE = /\b(?:just me|only me|nobody else|no one else)\b/i
const STORY = /\b(?:(?:they|he|she|somebody|someone|some (?:man|woman|lady|guy)|a (?:man|woman|lady|guy|person)|my \w+) (?:just )?(?:called|phoned|says?|said|asked|wants?|wanted|told|texted|claims?|claimed)|i (?:just |recently )?(?:got|had|received) (?:a|an|this|another) (?:\w+ ){0,2}(?:call|text|voicemail|message)|called me)\b/i
export const isGone = (text) => GONE.test(text)
export const isAlone = (text) => ALONE_WITH_US.test(text.replace(/[’‘]/g, "'"))
// "UPS called about a package I ordered": told ABOUT a call, to us. "Ma'am, I told you to hurry" is said TO somebody else on the line.
const REPORTED = (t) => /\b(?:called|phoned|rang|texted|asked|told|wants?|wanted|said|claimed|pretend(?:ed|ing))\b/i.test(t) && /\b(?:me|my|i|i'?m|i'?ve)\b/i.test(t) && !/\b(?:you|your|ma'?am|sir)\b/i.test(t)
export const isStory = (text) => STORY.test(text) || GONE.test(text) || ALONE.test(text) || REPORTED(text)
const OPENING = {
  likely_scam: (a) => `This has the signs of a scam: ${a.pattern.name}.`,
  suspicious: (a) => `I can't be sure yet, but this looks suspicious: it could be ${a.pattern.name}.`,
  no_clear_signs: () => "I don't hear the usual scam signs, but I can't confirm it's genuine.",
}
const STEP_PREFIX = { likely_scam: "Here's what to do:", suspicious: 'To be safe:', no_clear_signs: 'To be sure, check it yourself:' }

const norm = (s) => s.toLowerCase().replace(/[^a-z ]/g, '')

export class Dialogue {
  constructor() {
    this.history = []
    this.nudges = 0
    this.last = null
    this.lastAdvice = null
    this.stepPending = null
    this.resetRound()
  }

  resetRound() {
    this.phase = 'listen'
    this.signals = new Set()
    this.answeredNo = new Set()
    this.asked = new Set()
    this.warned = new Set()
    this.pending = null
    this.followUps = 0
    this.assessment = null
  }

  // True when these words would end the call (a goodbye, or "no" after the verdict): no model needed.
  wouldEnd(text) { return END.test(text) || (this.phase === 'wrap' && NO.test(text) && !detectSignals(redact(text)).size) }

  // A bare "hi" before the story: the caller is still starting, so wait for the rest instead of answering.
  isOpening(text) { return HELLO.test(text) && !this.history.some((h) => h.role === 'user') }

  // `extra`: signal names the language model heard in the same words (it only adds, never removes).
  turn(raw, extra = []) {
    const text = redact(raw)
    const sig = detectSignals(text)
    for (const s of extra) sig.add(s)
    this.nudges = 0
    this.history.push({ role: 'user', content: text })
    const leads = []
    if (text !== String(raw ?? '')) leads.push(SENSITIVE_LEAD)
    if (sig.has('danger')) leads.push(DANGER_LEAD)

    if (END.test(text) || (this.phase === 'wrap' && NO.test(text) && !sig.size)) {
      // Leaving before the verdict: if the signs already point to a scam, say so and give the safe step first.
      for (const x of sig) this.signals.add(x)
      const a = this.phase === 'wrap' ? null : assess(this.signals)
      return this.#reply(this.#goodbye(a && a.verdict !== 'no_clear_signs' ? a : null), leads)
    }
    if (this.phase === 'wrap' && [...sig].some((s) => s.startsWith('claim_') && !this.signals.has(s))) {
      this.resetRound(); this.stepPending = null
    }
    if (this.pending?.yesNo && YES.test(text)) sig.add(this.pending.signal)
    else if (this.pending?.yesNo && NO.test(text)) this.answeredNo.add(this.pending.signal)
    this.pending = null
    for (const s of sig) this.signals.add(s)

    const a = (this.assessment = assess(this.signals))
    if (!this.signals.has('already_shared')) {
      for (const s of Object.keys(PROTECT)) if (this.signals.has(s) && !this.warned.has(s)) {
        this.warned.add(s); if (!leads.includes(PROTECT[s])) leads.push(PROTECT[s])
      }
    }

    let r
    if (this.phase === 'wrap') r = sig.has('already_shared') ? this.#verdict(a) : this.#comment(a, sig)
    else {
      const q = this.#nextQuestion(a)
      const ready = a.decisive || this.signals.has('already_shared') || sig.has('ask_verdict') || sig.has('ask_report') || this.followUps >= 3 || (this.followUps >= 1 && !q)
      r = ready || !q ? this.#verdict(a) : this.#probe(q)
    }
    if (this.stepPending && r.kind !== 'verdict' && !r.say.includes(this.stepPending)) {
      r.say = r.say.replace(CLOSING, `The most important part: ${this.stepPending} ${CLOSING}`)
      r.brief.points.splice(-1, 0, `Repeat the safe step they did not hear: ${this.stepPending}`)
    }
    this.stepPending = null
    return this.#reply(r, leads)
  }

  // The caller barged in: keep only what they heard, and remember a safe step they missed.
  interrupted(heard) {
    const entry = this.history.findLast((h) => h.role === 'assistant')
    if (!entry) return
    const spoken = entry.content
    entry.content = String(heard ?? '')
    const step = this.last?.step
    if (step && !norm(entry.content).includes(norm(step).slice(0, 40)) && entry.content.length < 0.85 * spoken.length) this.stepPending = step
  }

  // What was actually spoken this turn (the model's wording), for the history.
  spoken(text) {
    const entry = this.history.findLast((h) => h.role === 'assistant')
    if (entry) entry.content = text
  }

  nudge() {
    this.nudges += 1
    if (this.nudges === 1) return this.#reply({ kind: 'nudge', say: 'Are you still there? Take your time.', brief: brief('nudge', ['Gently ask if they are still there.']) })
    return this.#reply({ kind: 'goodbye', end: true, say: "I'll let you go now. Remember: you can always hang up and call back on a number you trust. Goodbye.", brief: brief('goodbye', []) })
  }

  timeUp() {
    const step = this.stepPending ?? (this.phase === 'wrap' ? null : (this.assessment?.step ?? GENERIC.step))
    return this.#reply({ kind: 'goodbye', end: true, say: `${step ? `We're out of time, so the most important part: ${step} ` : ''}Thank you for calling Second Opinion. Goodbye.`, brief: brief('goodbye', []) })
  }

  bye() {
    return this.#reply(this.#goodbye())
  }

  // The person says to be alone with us: ask what happened, or, if the line heard the stranger, say how it looked and the one safe step.
  afterJoin(signals) {
    for (const s of signals) this.signals.add(s)
    const a = (this.assessment = assess(this.signals))
    if (a.verdict === 'no_clear_signs') return this.#reply({ kind: 'info', say: 'All right, it is only the two of us now. What did they want from you?', brief: brief('info', []) })
    return this.#reply(this.#verdict(a), ['All right, it is only the two of us now.'])
  }

  repeat() {
    const src = this.lastAdvice ?? this.last
    return this.#reply({ kind: 'repeat', say: src?.say ?? 'Tell me about the call you just had.', step: src?.step, brief: brief('repeat', []) }, [], false)
  }

  #nextQuestion(a) {
    const list = a.pattern === GENERIC ? GENERIC.questions : a.pattern.questions
    const known = (q) => {
      if (q.signal === 'claim') return a.claims.length > 0
      if (q.signal === 'payment') return PAYMENT.some((s) => this.signals.has(s))
      if (q.signal === 'ask') return ['asked_code', 'asked_card', 'asked_remote', 'fee', 'safe_account', ...PAYMENT].some((s) => this.signals.has(s))
      return this.signals.has(q.signal) || this.answeredNo.has(q.signal)
    }
    return list.find((q) => !this.asked.has(q.ask) && !known(q))
  }

  #probe(q) {
    this.asked.add(q.ask); this.pending = q; this.followUps += 1
    const ack = this.followUps === 1 && this.history.length <= 1 ? '' : `${ACKS[this.followUps % ACKS.length]} `
    return { kind: 'probe', say: `${ack}${q.ask}`, brief: brief('probe', ['Acknowledge the caller warmly in at most eight words, using only what they actually said. Add no facts, guesses or advice.', `Then ask exactly this question, word for word: "${q.ask}"`]) }
  }

  #verdict(a) {
    this.phase = 'wrap'
    const opening = OPENING[a.verdict](a)
    const shared = this.signals.has('already_shared') && a.verdict !== 'no_clear_signs'
    const why = a.verdict === 'no_clear_signs' ? '' : `${a.reason}${this.signals.has('caller_id_trusted') ? ` ${CALLER_ID_NOTE}` : ''}`
    const action = shared ? `Because you already did, act now: ${a.aftercare}` : `${STEP_PREFIX[a.verdict]} ${a.step}`
    const say = [opening, why, action, CLOSING].filter(Boolean).join(' ')
    const r = { kind: 'verdict', verdict: a.verdict, pattern: a.pattern.id, step: shared ? a.aftercare : a.step, say,
      brief: brief('verdict', [`Verdict: ${opening}`, why && `Reason: ${why}`, `${shared ? 'Urgent steps' : 'Next safe step'}: ${shared ? a.aftercare : a.step}`, `Then ask: "${CLOSING}"`].filter(Boolean)) }
    this.lastAdvice = r
    return r
  }

  #comment(a, sig) {
    const note = sig.has('ask_report') ? REPORT
      : sig.has('caller_id_trusted') ? CALLER_ID_NOTE
      : a.pattern.id === 'family' ? 'Even a voice you know can be copied from a short clip on the internet.'
        : `I understand. ${a.reason}`
    // Facts and advice after the verdict are spoken word for word, like the verdict itself.
    return { kind: 'info', say: `${note} ${CLOSING}`, brief: brief('info', []) }
  }

  #goodbye(a = null) {
    if (a) return { kind: 'goodbye', end: true, verdict: a.verdict, pattern: a.pattern.id, step: a.step, say: `Before you go: ${OPENING[a.verdict](a)} ${a.step} Goodbye.`, brief: brief('goodbye', []) }
    return { kind: 'goodbye', end: true, say: "You're welcome. Remember: you can always hang up and call back on a number you trust. Goodbye.", brief: brief('goodbye', []) }
  }

  #reply(r, leads = [], remember = true) {
    const out = { end: false, lead: leads.join(' '), ...r }
    if (remember) this.last = out
    this.history.push({ role: 'assistant', content: [out.lead, out.say].filter(Boolean).join(' ') })
    return out
  }
}

const brief = (kind, points) => ({ kind, points })

// "Somebody else is listening" mode: the line was merged into a live call, so two voices arrive as ONE sound and nobody
// says who speaks. The red flags stay those of patterns.js; what is decided here is only whether a flagged thing is being
// ASKED FOR right now (warn at once) or merely mentioned ("we will never ask for your PIN", "the gate code").
import { redact } from './redact.js'
import { detectSignals, assess } from './patterns.js'

// The rules speak at once, so they are strict: a clear request, or silence. Roundabout wording is the model's part, half a second later.
const ASK = /\b(?:read|tell|give|send|say|repeat|share|type in|confirm|verify|provide|spell|forward|text me|(?:i|we)(?:'ll| will| just|'d)? need|let me (?:have|know|get)|what(?:'s| is| was| are)|may i have|can i (?:have|get)|could i (?:have|get)|go ahead)\b/
// The code asked for without the word: "I'm sending you a text. Just tell me what it says."
const A_TEXT = /\b(?:sending|sent|send|get|got|receive) (?:you )?(?:a|the|that|another|my) (?:quick |little )?(?:text|message|sms)\b/
const WHAT_IT_SAYS = /\b(?:tell|read|give|send) (?:me|us|it|that)\b.{0,25}\b(?:says?|said|numbers?|digits|in it|back|to (?:me|us))\b|\bwhat (?:does it|it|that) says?\b/
const BACK_REF = /\b(?:read|tell|give|send|say|repeat|share|forward|need)\b.{0,30}\b(?:it|that|them|those|back|me)\b|\bwhat (?:it|that) says\b/
// "never give that to anyone", "you don't need to tell me": advice, not a request. "Don't worry, just read it" stays a request.
const ADVICE = /\b(?:never|don'?t|do not|won'?t|will not|wouldn'?t|shouldn'?t|should not|no need to|nobody|no one|not)\s+(?:\w+\s+){0,3}?(?:ask|asks|give|share|tell|read|need|send|require|request|say|have to|buy|pay|move|install)\b/
// Codes nobody can steal money with.
const PLAIN_PLACE = '(?:gate|door|building|garage|lock ?box|front|side|parking|elevator|meeting|class|booking|order|reservation|shed|cabin|house|apartment|unit|storage|locker|pool|gym|office|room|display|washer|dryer|machine|furnace|boiler|router|label|box|bottle|package)'
const PLAIN_CODE = new RegExp(`\\b(?:gate|door|building|entry|entrance|access|front|garage|lock ?box|alarm|elevator|parking|booking|confirmation|reservation|reference|order|pick ?up|tracking|error|coupon|voucher|discount|dress|class|course|join|joining|meeting|conference|color|wi-?fi|guest|network|product|billing|diagnosis|procedure|referral|rebate|store|game|room|invite|check-?in|ticket|serial|model|part|item) (?:pass)?(?:code|word|pin)|\\bcode (?:for|to|on|of|off) (?:\\w+ )?${PLAIN_PLACE}|\\bcode of conduct|\\b(?:choose|pick|set|create|make|change|reset|forgot|forget|new) (?:up )?(?:a |an |the |your |my )?(?:new |own |strong )?(?:password|pin|passcode)\\b`)
// "I can give you our verification code": the speaker offers their own number, nobody is asked for one.
const OFFER = /\b(?:(?:i|we)(?:'ll| will| can| could|'m going to)?|let me) (?:give|send|provide|tell|text) you\b/
const LAST_FOUR = /\blast (?:four|4)\b/
const TEXTED = /\b(?:sent|texted|texting|sending|text message|by text|on your (?:phone|screen)|one[- ]time|verification|security|authentication|log-?in|six[- ]digit|[4-8][- ]digit)\b/
const TEXTED_NUMBERS = /\b(?:numbers?|digits)\b.{0,20}\b(?:texted|sent (?:to )?you|on your (?:phone|screen))\b/
const ORDER = /\b(?:(?:i|we)(?:'ll| will)? need you to|you (?:need|have|must|had better) (?:to )?|you'?ll (?:need|have) to|you'?re going to|i want you to|please|go ahead|let'?s|now (?:take|go|put|buy|get|send|transfer|withdraw)|(?:you|then) (?:take|go|put|buy|send|withdraw|bring|transfer|open|download|install))\b|^(?:(?:okay|so|now|and|sir|ma'am),? )*(?:take|put|buy|get|go|send|withdraw|transfer|move|open|download|install)\b/
// Why somebody who cheats says you must pay.
const TROUBLE = /\b(?:bail|fine|fee|tax(?:es)?|owe|debt|lawyer|attorney|settle|warrant|refund|penalty|charges|hospital|(?:pay|cover|clear) (?:the |your |that |this |it|off|by|with|in))\b/
const CARD_BACK = /\b(?:scratch|(?:numbers?|codes?) (?:on|off|from)|the backs?|picture of|photo of)\b/
const GIFT_CARDS = /\b(?:gift|itunes|google play|steam|apple|target|walmart|prepaid) ?cards\b|\bgift ?cards\b/
const DANGER = /\b(?:hack(?:ed|ers?)?|thie(?:f|ves)|stolen|steal|compromis\w+|fraud\w*|safe|secure|protect\w*|not safe|in your name|new account|details|criminals?|investigation)\b/
const REMOTE_TOOL = /\b(?:any ?desk|team ?viewer|ultra ?viewer|remote (?:access|desktop|control)|(?:access|control|connect) (?:to |of )?your (?:computer|phone|screen|laptop|device))\b/
const RUN_IT = /\b(?:go to|open|visit) (?:the|a|this|my) (?:web ?)?(?:page|site|address|link)\b|\brun (?:the|a|this) (?:\w+ )?(?:program|app|file)\b|\b(?:program|app|file) run\b/
const SICK_PC = /\b(?:virus|hack\w*|refund|errors?|warnings?|infected|fix|malware|license|subscription)\b/
const CUT_OFF = /\b(?:power|electricity|gas|service|lights|account|benefits)\b.{0,30}\b(?:cut|shut|turned|switched) off\b|\bdisconnect(?:ed|ion)\b/
const COLLECT = /\b(?:pick(?:s|ing)? (?:it|them|that|the \w+) up|pick(?:s|ing)? up (?:the |your |that |all )?(?:cash|money|envelope|package|bag|gold)|collect(?:s|ing)? (?:it|the (?:cash|money|envelope)|your)|come(?:s)? (?:by |over )?(?:and |to )?(?:get|for|take|pick|collect) (?:it|the money|the cash|the envelope|them))\b/

const clean = (s) => s.toLowerCase().replace(/[’‘]/g, "'")
const sentences = (s) => s.split(/(?<=[.?!])\s+/).filter(Boolean)

// Each rule sees the last sentences of the mixed transcript (newest last) and every signal of the call so far.
const RULES = {
  code: ({ now, near, sig }) => !LAST_FOUR.test(now) && !(OFFER.test(now) && !BACK_REF.test(now.replace(OFFER, ''))) && ((sig(now).has('asked_code') && ASK.test(now) && !PLAIN_CODE.test(now) && !(PLAIN_CODE.test(near) && !TEXTED.test(near)))
    || (sig(near).has('asked_code') && TEXTED.test(near) && !PLAIN_CODE.test(near) && BACK_REF.test(now))
    || (ASK.test(now) && TEXTED_NUMBERS.test(now) && !/\b(?:confirmation|reference|order|tracking|policy|case|phone|e-?mail)\b/.test(now))
    || (A_TEXT.test(near) && WHAT_IT_SAYS.test(now))
    // Too late to ask: digits are already being read out after talk of a texted code.
    || (/\[number\]/.test(now) && sig(near).has('asked_code') && TEXTED.test(near) && !PLAIN_CODE.test(near))),
  card: ({ now }) => !LAST_FOUR.test(now) && ASK.test(now) && /\b(?:card number|cvv|cvc|security code|routing number|bank account number|checking account number|(?:number|digits)s? on (?:the (?:front|back) of )?(?:your|the) (?:\w+ )?card|(?:three|3|four|4)(?: digits| numbers)? on the back|expiration date|online banking login)\b/.test(now)
    && !/\bcall(?:ing)? (?:us |them |back )?(?:at |on )?(?:the )?number\b|\binsurance card\b|\blibrary card\b/.test(now),
  ssn: ({ now }) => !LAST_FOUR.test(now) && ASK.test(now) && /\b(?:your|the|full) (?:full )?social(?: security number| security|(?= number| so| please|[.,?]|$))/.test(now) && !/\bsocial security (?:admin|office|benefit|check|card)/.test(now),
  gift: ({ now, near, sig }) => sig(near).has('pay_giftcard') && ((GIFT_CARDS.test(near) && (CARD_BACK.test(now) || (sig(now).has('pay_giftcard') && TROUBLE.test(near)))) || (sig(now).has('pay_giftcard') && ORDER.test(now) && /\b(?:bail|fine|tax(?:es)?|owe|debt|lawyer|attorney|warrant|penalty|refund)\b/.test(near))),
  crypto: ({ now, sig }) => (sig(now).has('pay_crypto') && /\b(?:put|deposit|send|transfer|pay|machine|atm|convert|insert|scan)\b/.test(now) && ORDER.test(now)),
  wire: ({ now, near, sig, all }) => sig(now).has('pay_wire') && ORDER.test(now) && (['threat', 'pressure_secret', 'claim_government', 'claim_prize', 'fee'].some((s) => all.has(s)) || all.has('cut_off') || /\b(?:refund|fraud|reverse|hacked|bail|lawyer)\b/.test(near)),
  cash: ({ now, near }) => /\b(?:cash|money|gold)\b/.test(near) && (COLLECT.test(now) || (ORDER.test(now) && /\b(?:withdraw|take out)\b.{0,30}\b(?:cash|money|savings)\b/.test(now))),
  move: ({ now, near }) => ORDER.test(now) && /\b(?:move|transfer|shift|put|send)\b.{0,30}\b(?:money|savings|funds)\b/.test(now) && DANGER.test(near),
  remote: ({ now, near, sig, all }) => (REMOTE_TOOL.test(now) && (ORDER.test(now) || /\b(?:let|allow|give) (?:me|us)\b/.test(now))) || (SICK_PC.test(near) && all.has('claim_tech') && (RUN_IT.test(now) || (sig(now).has('asked_remote') && ORDER.test(now)))),
  threat: ({ now, all }) => all.has('claim_government') && /\byou(?:r|'ll|'re)?\b/.test(now) && /\b(?:arrest(?:ed)?|warrant|jail|deport(?:ed)?)\b/.test(now) && !/\bnot? .{0,20}\b(?:arrest|warrant)/.test(now),
}

const STOP = {
  code: 'Stop. Do not read out that code. No honest company asks for it on a call.',
  card: 'Stop. Do not give out card or account numbers on this call.',
  ssn: 'Stop. Do not give out your social security number on this call.',
  gift: 'Stop. Do not buy gift cards. Nobody honest asks to be paid that way.',
  crypto: 'Stop. Do not put money into a crypto machine. Nobody honest asks to be paid that way.',
  wire: 'Stop. Do not send any money on this call.',
  cash: 'Stop. Do not take out cash or hand it to anybody.',
  move: 'Stop. Do not move your money. A real bank never asks you to do that.',
  remote: 'Stop. Do not install or open anything they ask for.',
  threat: 'Stop. No government office threatens people with arrest on the phone.',
}
const FITS = {
  code: /\b(?:codes?|pin|pass(?:word|code)|numbers?|digits|text|message|says?|screen|phone)\b/, card: /\b(?:cards?|account|numbers?|digits|back)\b/, ssn: /\bsocial\b/, gift: /\b(?:cards?|vouchers?)\b/,
  crypto: /\b(?:crypto\w*|bit ?coins?|coins?|btc|machine|atm|wallet)\b/, wire: /\b(?:send|sent|pay|transfer|wire|zelle|venmo|cash ?app|western union|moneygram|money|dollars|fee)\b/,
  cash: /\b(?:cash|money|bills|gold|jewel\w*|envelope|withdraw|take (?:it|everything) out|savings|dollars)\b/, move: /\b(?:account|money|savings|funds|balance|transfer)\b/,
  remote: /\b(?:computer|laptop|phone|tablet|screen|app|program|software|page|site|website|link|browser|click|button|download|install|key(?:board)?|mouse|window)\b/,
}
export const ASKS = Object.keys(STOP)
const TAIL = { 1: 'I am asking the caller to end this call.', 2: 'This is the second time I say it. You can hang up now.', 3: 'Please hang up now, and call the company yourself on a number you trust.' }
const REPEAT_MS = 8000 // about as long as the warning itself takes to say

export class Listener {
  constructor(now = () => Date.now()) {
    this.now = now
    this.past = ''            // finished turns, redacted, only the tail
    this.text = ''            // the turn being spoken
    this.signals = new Set()  // every red flag of the call, from patterns.js
    this.warned = new Map()   // kind -> { n, at }
    this.standing = null      // a rule that fired on the last partial, waiting for confirmation
  }

  // `raw`: the running transcript of the present turn; `last`: the turn is over. Returns the warning to speak now, or null.
  hear(raw, last = false) {
    this.text = clean(redact(raw))
    const lines = sentences(this.tail())
    const now = lines.at(-1) ?? ''
    const near = lines.slice(-3).join(' ')
    const all = new Set([...this.signals, ...detectSignals(this.tail())])
    if (CUT_OFF.test(near)) all.add('cut_off')
    const hit = ADVICE.test(now) ? undefined : ASKS.find((k) => this.#may(k) && RULES[k]({ now, near, all, sig: detectSignals }))
    this.signals = all
    if (last) { this.past = near.slice(-400); this.text = '' }
    // A partial transcript still changes ("the call" becomes "the code"): speak once the same rule holds twice in a row.
    const sure = hit && (last || this.standing === hit)
    this.standing = hit ?? null
    return sure ? this.warn(hit) : null
  }

  // What the model reads: the last few sentences, secrets already removed, also a code that came in two halves.
  tail() { return redact(`${this.past} ${this.text}`.trim()).slice(-600) }

  #may(kind) { const w = this.warned.get(kind); return !w || (w.n < 3 && this.now() - w.at > REPEAT_MS) }

  warn(kind) {
    if (!STOP[kind] || !this.#may(kind)) return null
    const n = (this.warned.get(kind)?.n ?? 0) + 1
    this.warned.set(kind, { n, at: this.now() })
    return { kind, say: `${STOP[kind]} ${TAIL[n]}` }
  }

  // The model's answer counts only when the transcript has a word that fits it: "Hey, delivery driver here" was once heard as
  // "Pay delivery driver here" and answered with "cash".
  warnIfHeard(kind) { return FITS[kind]?.test(this.tail()) ? this.warn(kind) : null }

  assess() { return assess(this.signals) }
}

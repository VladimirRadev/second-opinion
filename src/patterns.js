// Scam-pattern library. Wording of reasons and steps follows the official guidance listed in SOURCES.

export const SOURCES = {
  s1: 'https://consumer.ftc.gov/features/how-avoid-imposter-scams',
  s2: 'https://consumer.ftc.gov/articles/scammers-use-fake-emergencies-steal-your-money',
  s3: 'https://consumer.ftc.gov/articles/avoiding-and-reporting-gift-card-scams',
  s4: 'https://consumer.ftc.gov/articles/how-spot-avoid-and-report-tech-support-scams',
  s5: 'https://consumer.ftc.gov/articles/how-avoid-government-impersonation-scam',
  s6: 'https://consumer.ftc.gov/articles/fake-prize-sweepstakes-and-lottery-scams',
  s7: 'https://consumer.ftc.gov/articles/what-know-about-cryptocurrency-and-scams',
  s8: 'https://www.fcc.gov/consumers/scam-alert/grandparent-scams-get-more-sophisticated',
  s9: 'https://www.uspis.gov/news/scam-article/smishing',
  s10: 'https://oig.ssa.gov/scam-awareness/',
  s11: 'https://www.fcc.gov/spoofing',
  s12: 'https://consumer.ftc.gov/articles/how-avoid-scam',
}

// Signals heard in the caller's words. `keepNegated` = the phrase itself contains a negation ("don't tell anyone").
const SIGNALS = {
  claim_bank: /\b(?:bank|banking|fraud (?:department|team|unit|protection)|credit card company|card company|visa|mastercard|paypal|chase|wells fargo|citi(?:bank)?|capital one|american express|amex|discover card)\b/,
  claim_family: /\b(?:grand(?:son|daughter|child|kid)s?|my (?:son|daughter|nephew|niece|grandson|granddaughter)|it'?s me|bail|in jail|car accident|in the hospital)\b/,
  claim_government: /\b(?:irs|tax (?:office|agency|department)|social security|ssa|medicare|police|sheriff|fbi|ftc|government|warrant|immigration|court)\b/,
  claim_delivery: /\b(?:package|parcel|delivery|courier|usps|ups|fedex|dhl|post office|redelivery|shipment)\b/,
  claim_tech: /\b(?:microsoft|apple|amazon|netflix|google|geek squad|norton|mcafee|windows|virus|tech support|your computer|my computer)\b/,
  claim_prize: /\b(?:i won|you won|you'?ve won|winner|prize|lottery|sweepstakes|jackpot)\b/,
  claim_invest: /\b(?:invest(?:ment|ing)?|trading (?:platform|app)|double (?:your|my) money)\b/,
  asked_code: /\b(?:code|pin|passcode|password|otp)\b|\b(?:read(?:ing)?|say(?:ing)?|giv(?:e|ing)) (?:them |him |her )?(?:back )?the (?:\w+ )?(?:numbers|digits) (?:they|he|she|that they) (?:sent|texted)|\b(?:four|five|six|eight|[4-8])[- ](?:numbers|digits|digit (?:code|number))\b|\b(?:numbers|digits) (?:off|from|on) (?:my|the) (?:phone|screen|text)/,
  asked_card: /\b(?:card number|credit card number|debit card number|cvv|cvc|numbers? on the back|expiration date|account number|routing number|bank details|online banking login)\b/,
  asked_remote: /\b(?:anydesk|teamviewer|remote (?:access|desktop|control)|screen ?shar(?:e|ing)|install (?:an |the |this |some )?(?:app|program|software)|download (?:an |the |this )?(?:app|program))\b/,
  pay_giftcard: /\b(?:gift ?cards?|itunes cards?|google play cards?|steam cards?)\b/,
  pay_crypto: /\b(?:bitcoin|crypto(?:currency)?|btc|usdt|crypto ?atm|bitcoin atm)\b/,
  pay_wire: /\b(?:wire (?:transfer|the money|money)|western union|moneygram|zelle|venmo|cash ?app)\b/,
  pay_cash_courier: /\b(?:courier (?:will |would )?(?:come|pick)|pick(?:s|ing)? up (?:the )?(?:cash|money)|withdraw (?:the )?cash|gold bars?|mail (?:the )?cash)\b/,
  safe_account: /\b(?:safe account|secure account|protect (?:your|my) money|move (?:my|your|the|all) (?:money|savings)|safety locker)\b/,
  pressure_secret: { re: /\b(?:secret|don'?t tell|do not tell|not to tell|not tell anyone|between us|don'?t hang up|stay on the line)\b/, keepNegated: true },
  pressure_urgent: /\b(?:right now|right away|immediately|urgent(?:ly)?|today|tonight|within (?:an|one|the) hour|or else|last chance|final notice)\b/,
  threat: /\b(?:arrest(?:ed)?|jail|warrant|deport(?:ed)?|lawsuit|sue you|suspend(?:ed)?|close (?:your|my) account|frozen)\b/,
  fee: /\b(?:(?:customs|shipping|processing|redelivery|delivery|release|small|withdrawal) (?:fee|charge|duty|payment)|pay (?:a |the )?(?:fee|tax|duty|charge)|fee to (?:release|collect|claim|withdraw))\b/,
  link: /\b(?:click(?:ed)? (?:a |the |on )?link|a link|the link|website they sent)\b/,
  guaranteed: /\b(?:guarantee(?:d|s)?|risk[- ]free|can'?t lose)\b/,
  caller_id_trusted: /\b(?:caller id|showed (?:the|my) bank|number looked (?:real|right|legit)|it said (?:it was )?my bank)\b/,
  already_shared: /\b(?:i (?:already )?(?:gave|told|read|sent|shared) (?:them|him|her|it)|already (?:gave|paid|sent|shared|bought|installed)|i paid|i bought (?:the )?gift ?cards?|i installed)\b/,
  self_initiated: /\b(?:i (?:ordered|bought something|placed an order|entered)|i'?m expecting|i am expecting|i was expecting|expecting a (?:package|delivery))\b/,
  danger: { re: /\b(?:hurt|kidnap(?:ped)?|threaten(?:ed|ing)? to (?:hurt|kill)|in danger|hostage|ransom)\b/, keepNegated: true },
  ask_report: { re: /\b(?:report (?:it|this|them|that)|where (?:do|can|should) i report|who (?:do|should|can) i (?:call|tell|report))\b/, keepNegated: true },
  ask_verdict: { re: /\b(?:is (?:it|this|that) (?:a )?scam|is (?:it|this|that) (?:real|legit|safe)|what (?:should|do) i do|should i (?:pay|call|trust|do))\b/, keepNegated: true },
}

const NOT_A_SECRET_CODE = /\b(?:zip|area|promo|dress|discount|postal|post|country|qr|bar|source|tax) $/
const CONDITIONAL = /\b(?:unless|if|until|before|when|or)\s+$/ // "arrested unless I paid" is a threat, not a payment
const NEGATION = /\b(?:didn'?t|did not|never|not|no|wasn'?t|don'?t|haven'?t|nobody)\b/

// The vocabulary the language model may use when it labels the caller's words. "danger" stays with the
// keyword rules: the model read "car accident" as danger and the emergency line then interrupted a normal story.
export const LABELS = Object.keys(SIGNALS).filter((s) => s !== 'danger')
export const PAYMENT = ['pay_giftcard', 'pay_crypto', 'pay_wire', 'pay_cash_courier']
const CLAIMS = Object.keys(SIGNALS).filter((k) => k.startsWith('claim_'))
export const DECISIVE = ['asked_code', 'asked_card', 'asked_remote', 'safe_account', 'pay_giftcard', 'pay_cash_courier']

export function detectSignals(text) {
  const t = String(text ?? '').toLowerCase().replace(/[’‘]/g, "'")
  const found = new Set()
  for (const [name, def] of Object.entries(SIGNALS)) {
    const re = new RegExp((def.re ?? def).source, 'g')
    for (const m of t.matchAll(re)) {
      const before = t.slice(0, m.index)
      if (name === 'asked_code' && NOT_A_SECRET_CODE.test(before)) continue
      if (name === 'already_shared' && CONDITIONAL.test(before)) continue
      const clause = before.slice(Math.max(before.search(/[^,.;!?]*$/), 0))
      if (!def.keepNegated && NEGATION.test(clause)) continue
      found.add(name); break
    }
  }
  return found
}

const q = (ask, signal, yesNo = true) => ({ ask, signal, yesNo })

export const PATTERNS = [
  {
    id: 'bank', name: 'someone pretending to be your bank', claims: ['claim_bank'],
    decisive: ['asked_code', 'asked_card', 'safe_account'], boost: ['pressure_urgent', 'caller_id_trusted'],
    questions: [q('Did they ask you for a code that was texted to you, or for your PIN or password?', 'asked_code'),
      q('Did they ask you to move money to another account to keep it safe?', 'safe_account'),
      q('Did they ask for your card number or the numbers on the back?', 'asked_card')],
    reason: 'Your real bank will never ask you to read out a code it texted you, or to move money to keep it safe.',
    step: 'Hang up and call the number on the back of your card yourself. Never read a code to anyone who calls you.',
    aftercare: 'Call your bank now on the number on your card, tell them you shared it, and ask them to lock the account and change your password.',
    sources: ['s1', 's12'],
  },
  {
    id: 'family', name: 'someone pretending to be a family member in trouble', claims: ['claim_family'],
    decisive: ['pay_cash_courier', 'pay_giftcard', 'pay_wire', 'pay_crypto'], boost: ['pressure_secret', 'pressure_urgent', 'threat'],
    questions: [q('Did they ask you to keep it secret, or not to call anyone else?', 'pressure_secret'),
      q('How did they want the money: cash, a courier, gift cards, or a transfer?', 'payment', false)],
    reason: 'Scammers pretend to be a relative in trouble and ask you to keep it secret. A voice can even be cloned.',
    step: 'Hang up and call your relative on the number you already have, or call another family member, even if they said to keep it secret.',
    aftercare: 'Call your bank, or the company that sold the gift cards, right away to try to stop the payment, and report it to the police.',
    sources: ['s2', 's8'],
  },
  {
    id: 'government', name: 'someone pretending to be a government agency', claims: ['claim_government'],
    decisive: ['pay_giftcard', 'pay_crypto', 'pay_wire', 'safe_account'], boost: ['threat', 'pressure_urgent'],
    questions: [q('Did they threaten you with arrest, a fine, or losing your benefits?', 'threat'),
      q('How did they want you to pay?', 'payment', false)],
    reason: "Government agencies don't call to threaten arrest, and they never demand gift cards, crypto, or a wire transfer.",
    step: 'Hang up and call the agency yourself, on a number from its official website.',
    aftercare: 'Contact your bank or payment company right away, and report it at report fraud dot F T C dot gov.',
    sources: ['s5', 's10'],
  },
  {
    id: 'delivery', name: 'a fake delivery fee', claims: ['claim_delivery'],
    decisive: ['fee', 'link', 'asked_card'], boost: ['pressure_urgent'],
    questions: [q('Did they ask you to pay a fee or click a link?', 'fee'),
      q('Are you actually waiting for something you ordered?', 'self_initiated')],
    reason: "Delivery companies don't call or text asking for a small fee or your card details to release a package.",
    step: "Don't pay and don't click. Go to the carrier's website yourself and use the tracking number from your order.",
    aftercare: 'Call your card company now and ask them to block the card.',
    sources: ['s9'],
  },
  {
    id: 'tech', name: 'a fake tech support call', claims: ['claim_tech'],
    decisive: ['asked_remote', 'asked_card'], boost: ['pressure_urgent'],
    questions: [q('Did they ask you to install an app, or to let them into your computer?', 'asked_remote'),
      q('Did they ask for a payment or your card details?', 'asked_card')],
    reason: "Real tech companies don't call you about a virus, and they never ask to get into your computer.",
    step: "Hang up and don't install anything. If you already did, disconnect from the internet and change your passwords from another device.",
    aftercare: 'Disconnect that computer from the internet, change your passwords from another device, and call your bank if you paid anything.',
    sources: ['s4'],
  },
  {
    id: 'prize', name: 'a fake prize', claims: ['claim_prize'],
    decisive: ['fee', 'pay_giftcard', 'pay_wire'], boost: ['pressure_urgent'],
    questions: [q('Do you have to pay anything, like a fee or tax, to get the prize?', 'fee'),
      q('Did you enter this contest yourself?', 'self_initiated')],
    reason: "If you have to pay to get a prize, it's not a prize.",
    step: "Don't pay anything, and stop answering them.",
    aftercare: 'Call your bank or card company right away and ask them to stop the payment.',
    sources: ['s6'],
  },
  {
    id: 'invest', name: 'a fake investment', claims: ['claim_invest'],
    decisive: ['guaranteed', 'fee'], boost: ['pay_crypto', 'pressure_urgent'],
    questions: [q('Did they promise guaranteed profits?', 'guaranteed'),
      q('Do you have to pay a fee to withdraw your money?', 'fee')],
    reason: 'Only scammers guarantee profits, or charge you fees to withdraw your own money.',
    step: "Don't send any more money, and talk it over with someone you trust before you do anything.",
    aftercare: 'Stop sending money, keep every message, and report it at report fraud dot F T C dot gov.',
    sources: ['s7'],
  },
]

export const GENERIC = {
  id: 'generic', name: 'someone pretending to be someone you trust', claims: [], decisive: [], boost: [],
  questions: [q('Who did they say they were?', 'claim', false),
    q('What did they ask you to do, or to pay?', 'ask', false),
    q('Did they ask for a code, a card number, or a password?', 'asked_code'),
    q('Did they rush you, or ask you to keep it secret?', 'pressure_secret')],
  reason: "Real organizations don't rush you, swear you to secrecy, or ask for codes or unusual payments.",
  step: 'Hang up, and contact the person or company yourself, using a number you already trust.',
  aftercare: 'Call your bank right away on the number on your card, and report it at report fraud dot F T C dot gov.',
  sources: ['s1', 's12'],
}

export const PAYMENT_REASON = 'Gift cards, crypto, wire transfers and cash couriers are how scammers get paid. Real companies and agencies never demand them.'
export const CALLER_ID_NOTE = 'And caller ID can be faked, so a familiar number proves nothing.'

const has = (signals, list) => list.filter((s) => signals.has(s))

export function topPattern(signals) {
  let best = GENERIC, bestScore = 0
  for (const p of PATTERNS) {
    // Who they claimed to be outweighs one red flag: a "grandson" asking for card numbers is still a family scam.
    const score = 5 * has(signals, p.claims).length + 4 * has(signals, p.decisive).length + has(signals, p.boost).length
    if (score > bestScore) { best = p; bestScore = score }
  }
  return best
}

export function assess(signals) {
  const pattern = topPattern(signals)
  const claims = has(signals, CLAIMS)
  const payment = has(signals, PAYMENT)
  const decisive = has(signals, DECISIVE).length > 0 || has(signals, pattern.decisive).length > 0
  let verdict = 'no_clear_signs'
  if (decisive || (claims.length && (payment.length || signals.has('pressure_secret') || signals.has('threat')))) verdict = 'likely_scam'
  else if (claims.length && !(signals.has('self_initiated') && !signals.has('pressure_urgent'))) verdict = 'suspicious'
  const reason = payment.length && !has(signals, pattern.decisive).some((s) => !PAYMENT.includes(s)) ? PAYMENT_REASON : pattern.reason
  return { verdict, decisive, pattern, reason, step: pattern.step, aftercare: pattern.aftercare, claims, payment }
}

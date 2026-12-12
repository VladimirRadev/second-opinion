import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectSignals, assess, PATTERNS, SOURCES } from '../src/patterns.js'

const sig = (text) => [...detectSignals(text)].sort()

test('detects claims, asks, payment and pressure signals', () => {
  assert.deepEqual(sig('Someone from my bank fraud team asked for the code they texted me'), ['asked_code', 'claim_bank'])
  assert.deepEqual(sig('He said he was my grandson, he is in jail and needs bail, and not to tell anyone'),
    ['claim_family', 'pressure_secret', 'threat'])
  assert.ok(detectSignals('they want me to buy Google Play gift cards').has('pay_giftcard'))
  assert.ok(detectSignals('they told me to install AnyDesk').has('asked_remote'))
  assert.ok(detectSignals('Amazon called about an order on my account').has('claim_tech'))
  assert.ok(detectSignals('move my savings to a safe account').has('safe_account'))
  assert.ok(detectSignals('a courier will pick up the cash tonight').has('pay_cash_courier'))
})

test('negated mentions in the same clause are ignored', () => {
  assert.equal(detectSignals("they didn't ask for any code").has('asked_code'), false)
  assert.equal(detectSignals('No, they asked for the code').has('asked_code'), true)
})

test('harmless phrases do not trigger the code signal', () => {
  assert.equal(detectSignals('they asked for my zip code').has('asked_code'), false)
  assert.equal(detectSignals('I got a promo code').has('asked_code'), false)
})

test('a decisive red flag gives a likely-scam verdict with the matching pattern', () => {
  const a = assess(detectSignals('my bank called and wanted the verification code'))
  assert.equal(a.verdict, 'likely_scam')
  assert.equal(a.decisive, true)
  assert.equal(a.pattern.id, 'bank')
  assert.match(a.step, /back of your card/)
})

test('impersonation plus pressure or a payment demand is a likely scam', () => {
  const a = assess(detectSignals('it was the IRS, they said I will be arrested today unless I pay'))
  assert.equal(a.verdict, 'likely_scam')
  assert.equal(a.pattern.id, 'government')
  assert.equal(assess(detectSignals('my grandson called, he needs money, it is a secret')).verdict, 'likely_scam')
})

test('a claim alone is suspicious; nothing at all is no clear signs', () => {
  assert.equal(assess(detectSignals('someone said they were from Microsoft')).verdict, 'suspicious')
  assert.equal(assess(detectSignals('a friend called to say hello')).verdict, 'no_clear_signs')
})

test('a delivery the caller ordered, with no fee or link, is not flagged', () => {
  const a = assess(detectSignals('UPS called about the package I ordered, they just confirmed the time'))
  assert.equal(a.verdict, 'no_clear_signs')
})

test('a delivery fee by phone is a likely scam', () => {
  const a = assess(detectSignals('a courier said my package is held and I must pay a small customs fee by card'))
  assert.equal(a.verdict, 'likely_scam')
  assert.equal(a.pattern.id, 'delivery')
})

test('every pattern has questions, a reason, a step and known sources', () => {
  for (const p of PATTERNS) {
    assert.ok(p.questions.length >= 2, p.id)
    assert.ok(p.reason && p.step && p.name, p.id)
    for (const s of p.sources) assert.ok(SOURCES[s]?.startsWith('https://'), `${p.id} ${s}`)
  }
})

test('bank brands and "read back the numbers they sent" are heard without the words bank or code', () => {
  const s = detectSignals('Someone from Chase fraud protection wanted me to verify by reading back the six numbers they sent me')
  assert.ok(s.has('claim_bank'))
  assert.ok(s.has('asked_code'))
  assert.ok(detectSignals('Where do I report this?').has('ask_report'))
})

test('"unless I paid" is a threat, not a payment already made', () => {
  const s = detectSignals('They said I would be arrested today unless I paid.')
  assert.ok(s.has('threat'))
  assert.ok(!s.has('already_shared'))
  assert.ok(detectSignals('I paid them already').has('already_shared'))
})

test('"the six numbers off my phone screen" is a code request', () => {
  assert.ok(detectSignals('A lady from the fraud people wanted the six numbers off my phone screen').has('asked_code'))
  assert.ok(detectSignals('he asked for the 6-digit code').has('asked_code'))
})

test('a family story with a request for card numbers stays a family scam', () => {
  assert.equal(assess(new Set(['claim_family', 'pressure_secret', 'asked_card'])).pattern.id, 'family')
  assert.equal(assess(new Set(['claim_bank', 'pay_giftcard'])).pattern.id, 'bank')
})

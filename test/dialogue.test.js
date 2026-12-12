import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Dialogue } from '../src/dialogue.js'

test('a decisive red flag on the first turn: protective lead, then the full verdict', () => {
  const d = new Dialogue()
  const r = d.turn('Someone from my bank just called and asked for the code they texted me')
  assert.equal(r.kind, 'verdict')
  assert.match(r.lead, /don't share that code/)
  assert.match(r.say, /signs of a scam: someone pretending to be your bank/)
  assert.match(r.say, /back of your card/)
  assert.match(r.say, /anything else/)
  assert.equal(r.end, false)
  assert.equal(r.verdict, 'likely_scam')
})

test('a vague story gets one question at a time, and a yes answer counts as the signal', () => {
  const d = new Dialogue()
  assert.match(d.turn('I just got a weird phone call').say, /Who did they say they were\?/)
  const r2 = d.turn('They said they were from Microsoft')
  assert.equal(r2.kind, 'probe')
  assert.match(r2.say, /install an app/)
  const r3 = d.turn('Yes, they did')
  assert.equal(r3.kind, 'verdict')
  assert.equal(r3.verdict, 'likely_scam')
  assert.match(r3.say, /fake tech support call/)
})

test('after three questions with no red flags the verdict is "no clear signs", never "safe"', () => {
  const d = new Dialogue()
  d.turn('I got a strange call')
  d.turn("I don't know, some company")
  d.turn('Nothing really')
  const r = d.turn('No')
  assert.equal(r.kind, 'verdict')
  assert.equal(r.verdict, 'no_clear_signs')
  assert.match(r.say, /can't confirm/)
  assert.doesNotMatch(r.say, /\bsafe\b(?! way| to)/)
})

test('a delivery the caller ordered: one question, then no clear signs', () => {
  const d = new Dialogue()
  const r1 = d.turn('UPS called about a package I ordered')
  assert.match(r1.say, /fee or click a link/)
  const r2 = d.turn('No, they just confirmed the time')
  assert.equal(r2.verdict, 'no_clear_signs')
})

test('asking "is it a scam?" gets the verdict at once', () => {
  const d = new Dialogue()
  d.turn('Someone said they were from the IRS')
  const r = d.turn('So is it a scam?')
  assert.equal(r.kind, 'verdict')
  assert.equal(r.verdict, 'suspicious')
})

test('if the caller already shared the code, the urgent steps come first and no "don\'t share" lead', () => {
  const d = new Dialogue()
  const r = d.turn('My bank called and I already gave them the code')
  assert.equal(r.kind, 'verdict')
  assert.equal(r.lead, '')
  assert.match(r.say, /act now: Call your bank now/)
})

test('numbers the caller reads out are never repeated, and the caller is asked to stop', () => {
  const d = new Dialogue()
  const r = d.turn('the bank wanted the code, it was 4 8 2 1')
  assert.match(r.lead, /don't read me any codes/)
  assert.doesNotMatch(r.say + r.lead + JSON.stringify(r.brief), /4 8 2 1|4821/)
  assert.doesNotMatch(d.history.map((h) => h.content).join(' '), /4 8 2 1/)
})

test('an interrupted verdict: the unheard safe step is repeated in the next answer', () => {
  const d = new Dialogue()
  d.turn('my bank asked for the code they texted me')
  d.interrupted('This has the signs of a scam')
  const r = d.turn('But the caller ID showed my bank')
  assert.equal(r.kind, 'info')
  assert.match(r.say, /caller ID can be faked/)
  assert.match(r.say, /back of your card/)
  assert.equal(d.history.at(-3).content, 'This has the signs of a scam')
})

test('a fully heard verdict is not repeated after an interruption at the very end', () => {
  const d = new Dialogue()
  const v = d.turn('my bank asked for the code they texted me')
  d.interrupted(v.say.replace(/ Is there anything else.*$/, ''))
  const r = d.turn('Okay, I understand')
  assert.doesNotMatch(r.say, /back of your card/)
})

test('goodbye after the verdict ends the call', () => {
  const d = new Dialogue()
  d.turn('my bank asked for the code they texted me')
  const r = d.turn("No, that's all, thank you")
  assert.equal(r.kind, 'goodbye')
  assert.equal(r.end, true)
})

test('a new story after a verdict starts a new round', () => {
  const d = new Dialogue()
  d.turn('my bank asked for the code they texted me')
  const r = d.turn('Also yesterday someone said I won a lottery')
  assert.equal(r.kind, 'probe')
  assert.match(r.say, /pay anything, like a fee or tax/)
})

test('danger words bring the emergency line first', () => {
  const r = new Dialogue().turn('they said they will hurt my son if I do not pay')
  assert.match(r.lead, /emergency number/)
})

test('silence: a nudge, then a goodbye; time limit: a goodbye with the step', () => {
  const d = new Dialogue()
  assert.equal(d.nudge().kind, 'nudge')
  assert.equal(d.nudge().end, true)
  const t = new Dialogue()
  t.turn('my grandson needs bail money and said keep it secret')
  t.interrupted('This has')
  const g = t.timeUp()
  assert.equal(g.end, true)
  assert.match(g.say, /call your relative/)
})

test('repeat gives back the last advice', () => {
  const d = new Dialogue()
  const v = d.turn('my bank asked for the code they texted me')
  assert.equal(d.repeat().say, v.say)
})

test('the brief for the model carries the decided points, not raw caller text', () => {
  const d = new Dialogue()
  const r = d.turn('I just got a weird phone call')
  assert.equal(r.brief.kind, 'probe')
  assert.ok(r.brief.points.some((p) => p.includes('Who did they say they were?')))
})

test('"I already did it" after the verdict brings the urgent steps', () => {
  const d = new Dialogue()
  d.turn('Amazon called and they want me to install an app')
  const r = d.turn('I already installed it')
  assert.equal(r.kind, 'verdict')
  assert.match(r.say, /act now: Disconnect that computer/)
})

test('after the verdict, "how do I report it" gets the official reporting channel', () => {
  const d = new Dialogue()
  d.turn('Someone from my bank asked for the code they texted me')
  const r = d.turn('Okay. Where do I report this?')
  assert.match(r.say, /report fraud dot F T C dot gov/)
  assert.match(r.say, /anything else/)
})

test('signals from the model are added to the keyword signals', () => {
  const d = new Dialogue()
  const r = d.turn('A lady wanted the six numbers off my phone screen', ['claim_bank', 'asked_code'])
  assert.equal(r.kind, 'verdict')
  assert.equal(r.verdict, 'likely_scam')
})

test('a caller who says bye before the verdict still hears it and the safe step when the signs point to a scam', () => {
  const d = new Dialogue()
  d.turn('They said they were from the government.')
  const r = d.turn('They said I would be arrested today. Okay, bye.')
  assert.equal(r.kind, 'goodbye')
  assert.equal(r.end, true)
  assert.match(r.say, /^Before you go: This has the signs of a scam: someone pretending to be a government agency\. Hang up and call the agency yourself/)
  const plain = new Dialogue().turn('Never mind, bye.')
  assert.match(plain.say, /^You're welcome/)
})

test('"That is all. Thank you." ends the call', () => {
  const d = new Dialogue()
  d.turn('Someone from my bank asked for the code they texted me')
  assert.equal(d.turn('That is all. Thank you.').kind, 'goodbye')
})

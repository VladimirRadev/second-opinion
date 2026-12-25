import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Listener, ASKS } from '../src/join.js'
import { CANNOT_JOIN, DOOR_GREETING, JOIN_GREETING, LOST_MODEL, isStory } from '../src/dialogue.js'
import { parseAsk } from '../src/llm.js'
import { createSim, flush } from './sim.js'

const hear = (...turns) => { const l = new Listener(() => 0); return turns.map((t) => l.hear(t, true)?.kind ?? null) }

test('a request is warned about; the same words mentioned for an honest reason are not', () => {
  for (const [kind, ...turns] of [
    ['code', 'I just sent you a six digit code.', 'Go ahead and read that back to me.'],
    ['code', 'What is the verification code we texted you?'],
    ['code', "I'm sending you a text to see if you're real.", 'When it comes, just tell me what it says.'],
    ['card', 'Please confirm your card number and the expiration date.'],
    ['ssn', 'I need your social security number to reopen the case.'],
    ['gift', 'You can pay the bail with gift cards from the pharmacy.'],
    ['crypto', 'You take the cash and put it in the bitcoin machine.'],
    ['wire', 'You won the lottery, congratulations.', 'You need to pay the fee by Zelle today.'],
    ['cash', 'Take out the cash today.', 'A courier will come and pick it up.'],
    ['move', 'You need to move your savings to a new account while I wait.'],
    ['remote', 'This is Microsoft, your computer has a virus.', 'Please download AnyDesk so I can take a look.'],
    ['remote', 'This is the Windows Security Center, your computer sends us errors.', 'Open your browser and go to the page I spell for you and let the little program run.'],
    ['threat', 'This is the IRS.', 'You will be arrested tonight.'],
  ]) assert.equal(hear(...turns).find(Boolean), kind, turns.join(' / '))
  for (const turns of [
    ['We will never ask you for your PIN or a code from a text message.'], ['Never give that code to anybody.'],
    ["What's the gate code?", "It's pound, one nine seven five."], ['You choose a new password when you turn it on.'],
    ["Let's get Mom a gift card for that garden place."], ['I was thinking a gift card, I can pick it up on Saturday, and you pay me back.'], ['I can give you our office verification code.'],
    ['You can call the number on the back of your card.'], ['Can you confirm the last four digits of my card number?'],
    ['The courier will come between two and four.'], ['Please bring your insurance card.'], ['I moved my savings to the credit union last year.'],
    ['Call the social security office on Monday.'], ['You are not under arrest, this is the IRS help line.'],
  ]) assert.deepEqual(hear(...turns).filter(Boolean), [], turns.join(' / '))
})

test('a partial transcript must hold twice before the line speaks', () => {
  const l = new Listener(() => 0)
  assert.equal(l.hear('Please read me the code'), null)
  assert.equal(l.hear('Please read me the coat'), null)
  assert.equal(l.hear('Please read me the code'), null)
  assert.equal(l.hear('Please read me the code we texted')?.kind, 'code')
})

test('the same request again: silent at first, louder after eight seconds, never more than three times', () => {
  let t = 0
  const l = new Listener(() => t), ask = () => l.hear('Read me the code we texted you.', true)?.say ?? null
  assert.match(ask(), /asking the caller to end this call/)
  t = 5000; assert.equal(ask(), null)
  t = 20000; assert.match(ask(), /second time/)
  t = 40000; assert.match(ask(), /call the company yourself/)
  t = 90000; assert.equal(ask(), null)
})

test('our own warnings and greetings, echoed back by a loudspeaker, trigger nothing', () => {
  for (const kind of ASKS) assert.deepEqual(hear(new Listener(() => 0).warn(kind).say).filter(Boolean), [], kind)
  assert.deepEqual(hear(JOIN_GREETING, DOOR_GREETING, CANNOT_JOIN, LOST_MODEL).filter(Boolean), [])
})

test('join mode: the ears are opened, everybody is told, warnings cannot be interrupted, ordinary talk gets no answer', async () => {
  const live = [], sim = createSim({ mode: 'door', emit: (e) => live.push(e) })
  await sim.setup()
  await sim.say('Okay.'); assert.equal(sim.sent.length, 0, 'still looking for the merge button')
  await sim.clock.advance(13000)
  assert.deepEqual(sim.sent.map((m) => m.type), ['config', 'text'])
  assert.deepEqual(sim.sent[0].session, { partialPrompts: true, reportInputDuringAgentSpeech: 'speech', interruptible: 'none' })
  assert.match(sim.lastTalk(), /Everybody on this call can hear me/)
  await sim.say('This is the fraud department of your bank.')
  await sim.clock.advance(60000)
  assert.equal(sim.talks().length, 1, 'no nudges and no answers between two people')
  await sim.say('Please read me the code we', false); await sim.say('Please read me the code we texted you', false)
  assert.match(sim.lastTalk(), /^Stop\. Do not read out that code\./)
  assert.equal(sim.sent.at(-1).interruptible, false); assert.equal(sim.sent.at(-1).preemptible, false)
  await sim.say('Okay, it is four eight two one five nine.')
  assert.equal(sim.talks().length, 2)
  assert.doesNotMatch(JSON.stringify(live), /four eight two one/, 'codes never reach the live view')
  await sim.say('He hung up.')
  assert.match(sim.lastTalk(), /^They are gone\. This has the signs of a scam: someone pretending to be your bank/)
  await sim.say('No, thank you, bye.')
  assert.match(sim.lastTalk(), /Goodbye/)
})

test('a phone caller who is alone gets the usual conversation; a voice that is not a story means the calls are merged', async () => {
  const alone = createSim({ mode: 'door' })
  await alone.setup(); await alone.say('Someone from my bank called and asked for the code they texted me')
  assert.match(alone.lastTalk(), /^Stop there: please don't share that code/)
  assert.ok(alone.sent.every((m) => m.type !== 'config'))
  const merged = createSim({ mode: 'door' })
  await merged.setup(); await merged.say("Hello? Ma'am, are you there? Who is that?")
  assert.match(merged.lastTalk(), /Everybody on this call can hear me/)
})

test('door: stories told to us, and voices from the other call', () => {
  for (const t of ['Hi. Someone from my bank just called and asked me to read them the code they texted me.', 'My grandson called me crying. He was in a car accident and needs money for a lawyer.',
    'A man from the fraud team wanted me to tell him the message my phone just got.', 'I just got a strange phone call and I feel uneasy.', 'UPS called about a package I ordered last week.', "It's just me here.", 'They hung up already.']) assert.ok(isStory(t), t)
  for (const t of ["Hello? Ma'am? Are you still there?", 'Who is that? What did you do?', "Ma'am, I told you, this is private.", 'Yes, this is the fraud department.', 'Grandma, who is on the phone?', 'Okay, I think you are both on now.']) assert.ok(!isStory(t), t)
})

test('the model adds what the rules miss, at the end of a sentence, one question at a time, and only from the fixed list', async () => {
  const asked = [], sim = createSim({ mode: 'join', ask: async (t) => { asked.push(t); return /green button/.test(t) ? 'remote' : null } })
  await sim.setup()
  await sim.say('Your machine sends us errors every night, sir')
  await sim.say('Open the page I spell for you and press the green button', false)
  assert.equal(sim.talks().length, 0)
  await sim.say('Open the page I spell for you and press the green button.')
  assert.match(sim.lastTalk(), /Do not install or open anything/)
  assert.ok(asked.length <= 3)
  const broken = createSim({ mode: 'join', ask: async () => { throw new Error('out of allowance') } })
  await broken.setup(); await broken.say('Read me the code we just texted you, please.')
  assert.match(broken.lastTalk(), /Do not read out that code/)
  assert.equal(parseAsk('{"ask":"none"}'), null); assert.equal(parseAsk('{"ask":"dance"}'), null); assert.equal(parseAsk({ ask: 'gift' }), 'gift')
})

test('the stranger cannot switch the listening off, and a model answer without a fitting word is not spoken', async () => {
  const sim = createSim({ mode: 'join', ask: async () => 'cash' })
  await sim.setup(); await sim.say("Hey, I'm the guy who wants the couch. No company. Just me.")
  assert.equal(sim.session.mode, 'join')
  await sim.say("Pay delivery driver here. I'm downstairs with your package.")
  assert.equal(sim.talks().length, 0)
  await sim.say('Put all the money in an envelope for him, please.')
  assert.match(sim.lastTalk(), /Do not take out cash/)
})

test('the time limit in a merged call says goodbye to everybody', async () => {
  const sim = createSim({ mode: 'join' })
  await sim.setup(); await sim.clock.advance(4 * 60 * 1000 + 30000)
  assert.match(sim.lastTalk(), /has to leave this call/); assert.ok(sim.ended())
})

const SAFE_RULE = /Do not read out any code and do not pay anything on this call\. Hang up and call your bank on the number on your card\.$/
const REQUEST = 'I just sent you a six digit code, read it back to me please.'

test('no model before the call: the line never claims to listen, says why to both, gives the safe rule once and leaves', async () => {
  for (const [why, ready] of [['the check says no', async () => false], ['the check fails', async () => { throw new Error('4006: daily free allocation used up') }], ['the check never answers', () => new Promise(() => {})]]) {
    const live = [], sim = createSim({ mode: 'door', ready, ask: async () => null, emit: (e) => live.push(e) })
    await sim.setup(); await sim.clock.advance(12500 + 9000)
    assert.deepEqual(sim.talks(), [CANNOT_JOIN], why); assert.match(CANNOT_JOIN, SAFE_RULE)
    assert.equal(live.find((e) => e.type === 'agent').kind, 'refusal')
    assert.equal(sim.sent.find((m) => m.type === 'text').interruptible, false, why)
    assert.ok(!sim.ended(), 'the sentence is said to the end first')
    await sim.say(REQUEST); await sim.clock.advance(20000)
    assert.ok(sim.ended(), why); assert.deepEqual(sim.talks(), [CANNOT_JOIN], why)
    assert.equal(sim.logs.filter((l) => l.event === 'join_refused').length, 1, why)
  }
})

test('the model is asked before the line announces itself, and only when the calls are merged', async () => {
  let checks = 0, answer
  const sim = createSim({ mode: 'door', ready: () => { checks++; return new Promise((r) => { answer = r }) } })
  await sim.setup(); assert.equal(checks, 0)
  await sim.say("Hello? Ma'am, are you there? Who is that?")
  assert.equal(checks, 1); assert.deepEqual(sim.talks(), [])
  answer(true); await flush(); await sim.clock.advance(20000)
  assert.deepEqual(sim.talks(), [JOIN_GREETING]); assert.ok(!sim.ended())
  const alone = createSim({ mode: 'door', ready: async () => { checks++ } })
  await alone.setup(); await alone.say('Someone from my bank called and asked for the code they texted me')
  assert.equal(checks, 1, 'a caller who is alone costs no check')
})

test('the model dies during the call: said once, with the safe rule, within two seconds; the instant rules go on', async () => {
  let up = true
  const live = [], sim = createSim({ mode: 'join', emit: (e) => live.push(e), ask: async () => { if (!up) throw new Error('4006: daily free allocation used up'); return null } })
  await sim.setup(); await sim.say('Good morning, this is the fraud department of your bank.')
  assert.deepEqual(sim.talks(), [])
  up = false
  await sim.say('We saw a strange payment on your account last night.'); await sim.clock.advance(2000)
  assert.deepEqual(sim.talks(), [LOST_MODEL]); assert.match(LOST_MODEL, SAFE_RULE)
  assert.equal(live.find((e) => e.type === 'agent').kind, 'notice')
  for (const t of ['It was nine hundred dollars, in another city.', 'You have to act now, before the money is gone.']) { await sim.say(t); await sim.clock.advance(15000) }
  assert.equal(sim.talks().length, 1, 'said once only')
  await sim.say(REQUEST)
  assert.match(sim.lastTalk(), /^Stop\. Do not read out that code\./); assert.ok(!sim.ended())
})

test('one failed answer is asked again and nobody hears about it', async () => {
  let n = 0
  const sim = createSim({ mode: 'join', ask: async () => { if (++n === 1) throw new Error('3040: out of capacity'); return 'remote' } })
  await sim.setup(); await sim.say('Open the page I spell for you and press the green button.')
  assert.deepEqual(sim.talks(), [])
  await sim.clock.advance(1000)
  assert.equal(n, 2); assert.equal(sim.talks().length, 1); assert.match(sim.lastTalk(), /Do not install or open anything/)
})

test('no answer at all for nine seconds counts as a dead model; a slow one does not, and its answer still counts', async () => {
  const dead = createSim({ mode: 'join', ask: () => new Promise(() => {}) })
  await dead.setup(); await dead.say('We saw a strange payment on your account last night.')
  await dead.clock.advance(8900); assert.deepEqual(dead.talks(), [])
  await dead.clock.advance(200); assert.deepEqual(dead.talks(), [LOST_MODEL])
  await dead.say('It was nine hundred dollars, in another city.'); await dead.clock.advance(30000); assert.equal(dead.talks().length, 1)
  // The slowest of 438 answers in the blind test took 8.1 seconds, in an honest call.
  const slow = createSim({ mode: 'join', ask: (t) => new Promise((r) => { slow.clock.setTimeout(() => r(/green button/.test(t) ? 'remote' : null), 8100) }) })
  await slow.setup()
  for (const t of ['Your machine sends us errors every night, sir.', 'Is that bad? I only use it for my photos.', 'Open the page I spell for you and press the green button.']) { await slow.say(t); await slow.clock.advance(4000) }
  await slow.clock.advance(20000)
  assert.equal(slow.talks().length, 1); assert.match(slow.lastTalk(), /Do not install or open anything/)
})

test('a dead model is not announced to somebody who is alone again, or after the line has left', async () => {
  const sim = createSim({ mode: 'join', ask: async () => { throw new Error('4006') } })
  await sim.setup(); await sim.say('We saw a strange payment on your account last night.'); await sim.say('He hung up.')
  await sim.clock.advance(5000)
  assert.ok(!sim.talks().includes(LOST_MODEL)); assert.match(sim.talks()[0], /only the two of us now/)
})

test('bench: the rules alone find the request in at least 5 of 6 development scam calls and interrupt none of the honest ones', () => {
  const calls = JSON.parse(readFileSync(new URL('../bench/join/dev-scripts.json', import.meta.url), 'utf8'))
  const spoke = calls.map((c) => ({ kind: c.kind, hit: hear(...c.lines.map((l) => l.text)).some(Boolean) }))
  assert.ok(spoke.filter((c) => c.kind === 'scam' && c.hit).length >= 5)
  assert.equal(spoke.filter((c) => c.kind === 'harmless' && c.hit).length, 0)
})

test('bench: 32 honest sentences full of dangerous words trigger nothing, 17 requests are all caught, word by word', () => {
  const s = JSON.parse(readFileSync(new URL('../bench/join/sentences.json', import.meta.url), 'utf8'))
  const spoke = (turns) => { const l = new Listener(() => 0); return turns.some((t) => t.split(' ').some((_, i, w) => l.hear(w.slice(0, i + 1).join(' '), i === w.length - 1))) }
  assert.deepEqual(s.honest.filter(spoke), []); assert.deepEqual(s.scam.filter((t) => !spoke(t)), [])
})

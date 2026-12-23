import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Listener, ASKS } from '../src/join.js'
import { DOOR_GREETING, JOIN_GREETING, isStory } from '../src/dialogue.js'
import { parseAsk } from '../src/llm.js'
import { createSim } from './sim.js'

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
  assert.deepEqual(hear(JOIN_GREETING, DOOR_GREETING).filter(Boolean), [])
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

// The phone path: somebody dials, perhaps merges us into another call, perhaps is alone. The line never guesses which of the two it is.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CANNOT_JOIN, DOOR_GREETING, IF_ALONE, IF_GONE, JOIN_GREETING, LEAVING, LOST_MODEL, isGone } from '../src/dialogue.js'
import { Listener } from '../src/join.js'
import { createSim, flush } from './sim.js'

const HELLO = "Hello? Ma'am, are you there? Who is that?"
const REQUEST = 'Read me the six digit code we texted you.'
const STOP = /^Stop\. Do not read out that code\./
const door = (extra = {}) => createSim({ mode: 'door', ask: async () => null, ...extra })
const joined = async (extra) => { const sim = door(extra); await sim.setup(); await sim.clock.advance(9000); await sim.say(HELLO); return sim }

test('the greeting for a phone caller: who it is, merge now, or press one', () => {
  assert.equal(DOOR_GREETING, 'This is Second Opinion, an automated helper. If the caller is still on your other line, press merge calls now. If you are alone, press one.')
})

test('review 1: somebody speaks over the greeting and the calls are merged: no nudge, no goodbye, and a request much later is still caught', async () => {
  const sim = door()
  await sim.setup(); await sim.clock.advance(4000); await sim.interrupt('This is Second Opinion, an automated')
  await sim.clock.advance(1000); await sim.say(HELLO)
  for (const t of ['This is the fraud department of your bank.', 'Oh my God, what do I do now?', 'Stay calm and listen to me carefully now.']) { await sim.clock.advance(8000); await sim.say(t); await sim.interrupt('Hello. This is') }
  await sim.clock.advance(90000)
  assert.deepEqual(sim.talks(), [JOIN_GREETING]); assert.ok(!sim.ended())
  await sim.say(REQUEST); assert.match(sim.lastTalk(), STOP)
})

test('review 2: nobody can talk the goodbye down, in a merged call and in a call alone', async () => {
  const sim = await joined()
  await sim.clock.advance(4 * 60 * 1000)
  assert.equal(sim.lastTalk(), LEAVING)
  assert.ok(sim.sent.filter((m) => m.type === 'text').every((m) => m.interruptible === false))
  await sim.interrupt('Second'); await sim.clock.advance(20000); assert.ok(sim.ended())
  const solo = createSim(); await solo.setup(); await solo.say('Someone from my bank asked for the code they texted me'); await solo.say('No, that is all, bye.')
  assert.match(solo.lastTalk(), /Goodbye/); assert.equal(solo.sent.at(-1).interruptible, false); assert.equal(solo.sent.at(-2).interruptible, false)
})

test('review 3: a stranger who talks about a call ("my colleague called you") is in a merged call like everybody else', async () => {
  for (const t of ['My colleague called you this morning about your account.', 'My supervisor wants to speak to you.', 'Somebody said your account was used in Texas.']) {
    const sim = door(); await sim.setup(); await sim.clock.advance(6000); await sim.say(t)
    assert.equal(sim.session.mode, 'join', t); assert.equal(sim.lastTalk(), JOIN_GREETING, t)
    await sim.clock.advance(3000); await sim.say(REQUEST); assert.match(sim.lastTalk(), STOP, t)
  }
})

test('review 4: no words of the other side switch the listening off', async () => {
  for (const t of ["Hi, it's the courier. Your neighbor said he left the gate open.", "He's gone to the bank already.", 'They left a note for you, ma\'am.', 'No company. Just me.']) {
    const sim = await joined(); await sim.say(t); await sim.clock.advance(2000)
    assert.equal(sim.session.mode, 'join', t); assert.deepEqual(sim.talks(), [JOIN_GREETING], t)
  }
  const sim = await joined()
  for (const t of ['This is the fraud department of your bank.', 'Before we go on, are you alone in the house?', 'Yes, I am alone.']) await sim.say(t)
  assert.equal(sim.session.mode, 'join', 'said later than the first two turns, it is part of their talk')
})

test('review 4: "they hung up" is answered once with the key, and the line keeps listening', async () => {
  const sim = await joined()
  await sim.say('Good morning, how are you today, ma\'am?'); await sim.say('They hung up.')
  assert.equal(sim.lastTalk(), IF_GONE); assert.equal(IF_GONE, 'If they are gone, press one and we talk about it.')
  const n = sim.talks().length; await sim.say('He hung up on me.'); await sim.say('Okay, goodbye.'); await sim.clock.advance(30000)
  assert.equal(sim.talks().length, n, 'said once'); assert.ok(!sim.ended())
  await sim.say(REQUEST); assert.match(sim.lastTalk(), STOP)
  assert.ok(isGone('He hung up.') && isGone("They're gone.") && isGone('She just hung up on me') && !isGone('He left the package.') && !isGone('Is he gone?'))
})

test('review 5: the words that open the door are not lost: the rules read them at once, the model after the check', async () => {
  const sim = door(); await sim.setup(); await sim.clock.advance(3000)
  await sim.say("Ma'am, I just sent you a six digit code to your phone."); await sim.clock.advance(9000)
  await sim.say('Read it back to me now, please.'); assert.match(sim.lastTalk(), STOP)
  const first = door(); await first.setup(); await first.say('Please read me the six digit code we just texted you.')
  assert.match(first.talks()[0], STOP); assert.equal(first.talks()[1], JOIN_GREETING)
  const asked = [], model = door({ ask: async (t) => { asked.push(t); return 'remote' } })
  await model.setup(); await model.say('Okay.'); await model.say('Open the page I spell for you and press the green button.')
  assert.match(asked[0], /^okay\. open the page/); assert.match(model.lastTalk(), /Do not install or open anything/)
})

test('review 6: a person who is alone presses one and is asked what happened; the signs heard before count', async () => {
  const sim = door(); await sim.setup(); await sim.clock.advance(5000); await sim.dtmf('1')
  assert.equal(sim.session.mode, 'solo'); assert.match(sim.lastTalk(), /only the two of us now\. What did they want from you\?$/)
  await sim.say('Someone from my bank called and asked for the code they texted me')
  assert.match(sim.lastTalk(), /^Stop there: please don't share that code/)
  const late = await joined(); await late.say('This is the fraud department of your bank.'); await late.say(REQUEST); await late.dtmf('1')
  assert.match(late.lastTalk(), /^All right, it is only the two of us now\. This has the signs of a scam: someone pretending to be your bank/)
})

test('key 1 after a call in which the line had no reason to warn: no verdict from words it merely heard (the gate code of an honest courier)', async () => {
  const sim = await joined(); await sim.say("Hi, it's Sam with your delivery. I'm standing downstairs with a big box."); await sim.say("The gate is locked. What's the gate code?"); await sim.say("It's pound, one nine seven five.")
  await sim.dtmf('1'); assert.match(sim.lastTalk(), /What did they want from you\?$/); assert.ok(!sim.talks().some((t) => /scam/.test(t)))
})

test('key 1 during the greeting: Twilio sends the key and then an "interrupt" for the greeting it cut off; that is not a caller who talks over our answer', async () => {
  const sim = door(); await sim.setup(); await sim.clock.advance(3000); await sim.say('Someone from my bank wants the code they texted me.', false)
  await sim.dtmf('1'); await sim.interrupt('This is Second Opinion, an automated helper. If the')
  assert.equal(sim.session.metrics.interrupts, 0); const n = sim.talks().length
  await sim.clock.advance(10000); await sim.interrupt('All right, it is'); assert.equal(sim.session.metrics.interrupts, 1); assert.equal(sim.talks().length, n)
})

test('no words ever switch to the talk with one person, not even "I am alone": a scammer asks exactly that', async () => {
  for (const t of ["No, it's just me.", 'Yes, I am alone.', "I'm alone here"]) {
    const sim = door(); await sim.setup(); await sim.clock.advance(12500); assert.deepEqual(sim.talks(), [JOIN_GREETING])
    await sim.say('Are you alone?'); await sim.say(t)
    assert.equal(sim.session.mode, 'join', t)
    await sim.say(REQUEST); assert.match(sim.lastTalk(), STOP, t)
  }
  const sim = await joined(); await sim.say('Yes, I am alone.'); await sim.clock.advance(6000)
  assert.equal(sim.lastTalk(), IF_ALONE, 'after a pause it hears about the key')
  await sim.dtmf('1'); assert.equal(sim.session.mode, 'solo')
})

test('review 6: somebody alone who tells his story without the key is told about the key, once, after a pause', async () => {
  const sim = door(); await sim.setup(); await sim.clock.advance(11000); await sim.say('Hi, can you help me please?'); await sim.clock.advance(11000)
  await sim.say('My bank called me and they wanted the code they texted me.')
  const n = sim.talks().length; await sim.clock.advance(3000); assert.equal(sim.talks().length, n, 'not at once')
  await sim.clock.advance(3000); assert.equal(sim.lastTalk(), IF_ALONE); assert.equal(IF_ALONE, 'If you are alone with me, press one.')
  await sim.say('My bank called me and they wanted my card number too.'); await sim.clock.advance(20000); assert.equal(sim.talks().filter((t) => t === IF_ALONE).length, 1)
  const talking = await joined(); await talking.say('My colleague called you this morning about your account.'); await talking.clock.advance(3000); await talking.say('Oh', false); await talking.clock.advance(20000)
  assert.ok(!talking.talks().includes(IF_ALONE), 'two people who go on talking do not hear it')
})

test('review 7: announced into silence, the line announces itself once more at the first sentence it hears', async () => {
  const sim = door(); await sim.setup(); await sim.clock.advance(22000)
  await sim.say('Okay.'); assert.deepEqual(sim.talks(), [JOIN_GREETING])
  await sim.say('Hello, are you back, ma\'am?', false); await sim.say('Hello, are you back, ma\'am? This is the fraud department.')
  await sim.say('Who is that talking, please?'); await sim.clock.advance(30000)
  assert.deepEqual(sim.talks(), [JOIN_GREETING, JOIN_GREETING])
  const warned = door(); await warned.setup(); await warned.clock.advance(22000); await warned.say(REQUEST); await warned.say('What was that, who is speaking?')
  assert.match(warned.talks()[1], STOP); assert.equal(warned.talks()[2], JOIN_GREETING, 'the warning goes first')
})

test('review 7: no second announcement when somebody answered the first one; but after a long silence, yes', async () => {
  const sim = await joined(); await sim.clock.advance(9000); await sim.say('This is the fraud department of your bank.'); await sim.clock.advance(60000); await sim.say('Are you still there, ma\'am? Listen.')
  assert.deepEqual(sim.talks(), [JOIN_GREETING])
  const muttered = door(); await muttered.setup(); await muttered.say('Where is that merge button now?'); await muttered.clock.advance(30000); await muttered.say('Hello, who is there with you, please?')
  assert.deepEqual(muttered.talks(), [JOIN_GREETING, JOIN_GREETING])
})

test('keys in a merged call: only 1 does something; 0 never ends a call that was merged', async () => {
  const sim = await joined(); await sim.say('This is the fraud department of your bank.')
  for (const d of ['0', '2', '9', '*', '#']) await sim.dtmf(d)
  await sim.clock.advance(20000); assert.deepEqual(sim.talks(), [JOIN_GREETING]); assert.ok(!sim.ended())
  await sim.dtmf('1'); const n = sim.talks().length; await sim.dtmf('0'); await sim.clock.advance(5000)
  assert.equal(sim.talks().length, n); assert.ok(!sim.ended())
  const atDoor = door(); await atDoor.setup(); await atDoor.dtmf('0'); await atDoor.clock.advance(5000); assert.deepEqual(atDoor.sent, [])
})

test('after key 1 in a merged call the warnings of the listener stay on, and cannot be interrupted', async () => {
  const sim = await joined(); await sim.dtmf('1')
  assert.deepEqual(sim.sent.filter((m) => m.type === 'config').at(-1).session, { partialPrompts: false, reportInputDuringAgentSpeech: 'dtmf', interruptible: 'speech' })
  const from = sim.sent.length; await sim.say('Good. Withdraw the money today and the driver will come and pick it up.')
  assert.match(sim.sent[from].token, /^Stop\. Do not take out cash/); assert.equal(sim.sent[from].interruptible, false)
})

test('review 13: no question to the model while the check is still open; the words heard meanwhile are read right after it', async () => {
  let answer; const asked = [], sim = door({ ready: () => new Promise((r) => { answer = r }), ask: async (t) => { asked.push(t); return null } })
  await sim.setup(); await sim.say(HELLO); await sim.clock.advance(1000); await sim.say('This is the fraud department, somebody took money.'); await sim.clock.advance(2500)
  assert.deepEqual(asked, []); assert.deepEqual(sim.talks(), [])
  answer(true); await flush(); assert.equal(asked.length, 1); assert.match(asked[0], /somebody took money/); assert.deepEqual(sim.talks(), [JOIN_GREETING])
})

test('review 14: once the goodbye has begun, a late answer of the model says nothing more', async () => {
  let answer; const sim = createSim({ mode: 'join', ask: () => new Promise((r) => { answer = r }) })
  await sim.setup(); await sim.clock.advance(9000); await sim.say('Good morning, this is your bank calling.'); answer(null); await flush()
  await sim.clock.advance(230500); await sim.say('Just tell me what that text message on your screen is about.'); await sim.clock.advance(1500)
  answer('code'); await flush(); await sim.clock.advance(5000)
  assert.deepEqual(sim.talks(), [LEAVING])
})

test('a late answer of the model says nothing after the call is closed, and a lost model is not announced after the line has left', async () => {
  let answer; const sim = createSim({ mode: 'join', ask: () => new Promise((r) => { answer = r }) })
  await sim.setup(); await sim.say('Just tell me what that text message on your screen is about.'); sim.session.close(); answer('code'); await flush()
  assert.deepEqual(sim.sent, [])
  const left = createSim({ mode: 'join', ask: () => new Promise(() => {}) })
  await left.setup(); await left.clock.advance(235000); await left.say('We saw a strange payment on your account last night.'); await left.clock.advance(10000)
  assert.ok(!left.talks().includes(LOST_MODEL)); assert.equal(left.lastTalk(), LEAVING)
})

test('review 16: Twilio refuses the settings of the merged call: the line does not claim to listen, it gives the safe rule and leaves', async () => {
  const sim = await joined(); await sim.clock.advance(300)
  await sim.session.handle({ type: 'error', description: "Invalid message received, code: 64107, type: config, error: Unexpected fields in 'session': [foo]" })
  assert.equal(sim.lastTalk(), CANNOT_JOIN); await sim.clock.advance(30000); assert.ok(sim.ended())
  const later = await joined(); await later.clock.advance(60000); await later.session.handle({ type: 'error', description: 'something else' })
  assert.deepEqual(later.talks(), [JOIN_GREETING]); assert.ok(!later.ended())
})

test('the settings of a merged call: the speech model Flux, words while they are spoken, words and keys while the line speaks', async () => {
  const sim = await joined()
  assert.deepEqual(sim.sent[0], { type: 'config', language: { code: 'en-US', speechModel: 'flux' }, session: { partialPrompts: true, reportInputDuringAgentSpeech: 'any', interruptible: 'none' } })
})

test('codes never reach the model, the live view or the log of a merged call; other words never reach the log', async () => {
  const asked = [], live = [], sim = door({ ask: async (t) => { asked.push(t); return null }, emit: (e) => live.push(e) })
  await sim.setup(); await sim.say('Good morning, this is Mark from your bank.')
  for (const t of ['Okay, it says four eight two.', 'Yes.', 'One five nine.', 'I mean 482, 159.', 'The number is 482159, right?']) await sim.say(t)
  sim.session.close()
  const pairs = new Listener(() => 0); for (const t of ['It says four eight.', 'Two one.', 'Five nine.']) pairs.hear(t, true)
  assert.equal(pairs.tail(), 'it says [number].', 'also a code told in pairs, turn by turn')
  assert.ok(asked.length >= 2); assert.doesNotMatch(JSON.stringify(asked), /482|159|four eight two|one five nine/i)
  assert.doesNotMatch(JSON.stringify(live), /482159|482, 159/); assert.doesNotMatch(JSON.stringify(sim.logs), /mark|morning|482|eight/i)
})

test('two failures count only in a row: a good answer in between starts the count again', async () => {
  let n = 0; const sim = createSim({ mode: 'join', ask: async () => { if (++n % 2) throw new Error('3040'); return null } })
  await sim.setup()
  for (const t of ['We saw a strange payment on your account last night.', 'It was nine hundred dollars, in another city.', 'Did you travel there this week, by any chance?']) { await sim.say(t); await sim.clock.advance(5000) }
  assert.ok(n >= 6); assert.deepEqual(sim.talks(), [])
})

test('three-way call 26 Dec: "Hello?" was spoken before the announcement, its text came 1.5 s after it: the line does not cut itself off to begin again', async () => {
  const sim = door()
  await sim.setup(); await sim.clock.advance(12500); assert.deepEqual(sim.talks(), [JOIN_GREETING])
  await sim.clock.advance(1500); await sim.say("Hello? Are you still there, ma'am?")
  await sim.clock.advance(11000); await sim.say('Hello. I have a package for you. The gate is locked.')
  assert.deepEqual(sim.talks(), [JOIN_GREETING])
})

test('three-way call 26 Dec: "He hung up." repeats no old request: the line tells about the key at once, and the next request is still caught', async () => {
  let asked = 0
  const sim = await joined({ ask: async (text) => { asked += 1; return /read it back/.test(text) ? 'code' : null } })
  await sim.clock.advance(9000); await sim.say('We sent you a six digit code. Please read it back to me.'); await flush(); assert.match(sim.lastTalk(), STOP)
  await sim.clock.advance(20000); const n = sim.talks().length, before = asked
  await sim.say('He hung up.', false); await sim.say('He hung up.'); await flush(); await sim.clock.advance(2000)
  assert.deepEqual(sim.talks().slice(n), [IF_GONE]); assert.equal(asked, before)
  await sim.say('No, I am still here. Now read it back to me, that code.'); await flush(); assert.match(sim.lastTalk(), STOP)
})

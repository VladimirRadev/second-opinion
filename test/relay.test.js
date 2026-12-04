import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSim, scriptedLLM, validateOutgoing } from './sim.js'

const BANK = 'Someone from my bank called and asked for the code they texted me'

test('the protective lead is spoken first, then the model reply, then last=true', async () => {
  const sim = createSim({ llm: scriptedLLM(['That has every sign of a bank impersonation scam. Hang up and call the number on your card. Anything else?']) })
  await sim.setup()
  await sim.say(BANK)
  const talk = sim.lastTalk()
  assert.match(talk, /^Stop there: please don't share that code with anyone\. That has every sign/)
  assert.equal(sim.sent.at(-1).last, true)
  assert.ok(sim.sent.filter((m) => m.type === 'text').every((m) => m.interruptible === true && m.preemptible === true))
})

test('the model gets the decided plan and only redacted caller text', async () => {
  const llm = scriptedLLM(['Okay.'])
  const sim = createSim({ llm })
  await sim.setup()
  await sim.say('my bank wanted the code, it was 4 8 2 1')
  const [messages] = llm.calls
  assert.match(messages[0].content, /Reply plan \(verdict\)/)
  assert.doesNotMatch(JSON.stringify(messages), /4 8 2 1/)
  assert.equal(messages.at(-1).role, 'user')
})

test('without a model, the template reply is spoken', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.say(BANK)
  assert.match(sim.lastTalk(), /back of your card/)
})

test('model error, slow first token, or an unsafe sentence: the template is used and counted', async () => {
  for (const llmOf of [
    () => scriptedLLM([], { fail: 'boom' }),
    (clock) => scriptedLLM(['Too late. '], { clock, msPerToken: 5000 }),
    () => scriptedLLM(['Please read me the code they sent you. ']),
  ]) {
    const sim = createSim()
    sim.session.llm = llmOf(sim.clock)
    await sim.setup()
    await sim.say(BANK)
    await sim.clock.advance(2600)
    assert.match(sim.lastTalk(), /back of your card/, 'template spoken')
    assert.doesNotMatch(sim.lastTalk(), /read me the code|Too late/)
    sim.session.close()
    assert.equal(sim.logs.at(-1).fallbacks, 1)
  }
})

test('digits in a model reply are never spoken', async () => {
  const sim = createSim({ llm: scriptedLLM(['Call 1 800 555 0100 to report it. ']) })
  await sim.setup()
  await sim.say(BANK)
  assert.doesNotMatch(sim.lastTalk(), /\d{3}/)
  assert.match(sim.lastTalk(), /Call the number to report it/)
})

test('barge-in stops the current turn: no more tokens from it, and the unheard step comes back', async () => {
  const sim = createSim()
  sim.session.llm = scriptedLLM(['This is a scam. Hang up and call the number on the back of your card. Anything else? '], { clock: sim.clock, msPerToken: 200 })
  await sim.setup()
  await sim.say(BANK)
  await sim.clock.advance(900)
  const before = sim.sent.length
  await sim.interrupt('This is a scam.')
  await sim.clock.advance(5000)
  assert.equal(sim.sent.length, before, 'nothing sent after the interrupt')
  sim.session.llm = null
  await sim.say('But the caller ID showed my bank')
  assert.match(sim.lastTalk(), /caller ID can be faked.*back of your card/)
})

test('a new prompt while a reply is still streaming drops the old turn', async () => {
  const sim = createSim()
  sim.session.llm = scriptedLLM(['one two three four five six seven eight. ', 'Second answer. '], { clock: sim.clock, msPerToken: 300 })
  await sim.setup()
  await sim.say('I got a weird call')
  await sim.clock.advance(700)
  await sim.say('They said they were from Microsoft')
  await sim.clock.advance(5000)
  const tokens = sim.sent.filter((m) => m.type === 'text').map((m) => m.token).join('')
  assert.doesNotMatch(tokens, /eight/)
  assert.match(sim.lastTalk(), /Second answer\./)
})

test('silence: a nudge, then a goodbye and the end message after the goodbye is spoken', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.say('I got a weird call')
  await sim.clock.advance(20000)
  assert.match(sim.lastTalk(), /still there/)
  await sim.clock.advance(12000)
  assert.match(sim.lastTalk(), /Goodbye/)
  assert.equal(sim.ended(), false, 'end waits for the goodbye to be spoken')
  await sim.clock.advance(10000)
  assert.equal(sim.ended(), true)
})

test('the call time limit wraps up and ends', async () => {
  const sim = createSim({ limits: { maxCallMs: 60000, silenceMs: 100000 } })
  await sim.setup()
  await sim.say('my grandson needs bail money')
  await sim.clock.advance(61000)
  assert.match(sim.talks().join(' '), /out of time/)
  await sim.clock.advance(25000)
  assert.equal(sim.ended(), true)
})

test('keypad: 1 repeats the advice, 0 says goodbye and ends', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.say(BANK)
  const verdict = sim.lastTalk()
  await sim.dtmf('1')
  assert.ok(verdict.endsWith(sim.lastTalk()))
  await sim.dtmf('0')
  assert.match(sim.lastTalk(), /Goodbye/)
  await sim.clock.advance(10000)
  assert.equal(sim.ended(), true)
})

test('partial prompts are ignored', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.say('my bank', false)
  assert.equal(sim.sent.length, 0)
})

test('a reconnect setup keeps the conversation', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.say('They said they were from Microsoft')
  await sim.setup({ connectionType: 'reconnect', reconnectAttempt: 1 })
  await sim.say('Yes')
  assert.match(sim.lastTalk(), /fake tech support/)
})

test('one metrics line at close, without phone numbers or caller words', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.say(BANK)
  sim.session.close()
  sim.session.close()
  const ends = sim.logs.filter((l) => l.event === 'call_end')
  assert.equal(ends.length, 1)
  assert.equal(ends[0].verdict, 'likely_scam')
  assert.deepEqual(ends[0].patterns, ['bank'])
  assert.doesNotMatch(JSON.stringify(sim.logs), /5555550100|texted me/)
})

test('the schema check rejects fields Twilio would refuse', () => {
  assert.throws(() => validateOutgoing({ type: 'text', token: 'x', last: true, foo: 1 }), /64107/)
  assert.throws(() => validateOutgoing({ type: 'speak', token: 'x' }), /64107/)
})

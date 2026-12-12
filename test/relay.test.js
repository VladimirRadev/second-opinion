import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSim, scriptedLLM, validateOutgoing } from './sim.js'

const BANK = 'Someone from my bank called and asked for the code they texted me'

const VAGUE = 'I just got a weird phone call'

test('the protective lead is spoken first, then the verdict word for word, then last=true, even with a model', async () => {
  const llm = scriptedLLM(['Improvised advice. '])
  const sim = createSim({ llm })
  await sim.setup()
  await sim.say(BANK)
  const talk = sim.lastTalk()
  assert.match(talk, /^Stop there: please don't share that code with anyone\. This has the signs of a scam/)
  assert.match(talk, /back of your card/)
  assert.doesNotMatch(talk, /Improvised/)
  assert.equal(llm.calls.length, 0, 'verdicts never go to the model')
  assert.equal(sim.sent.at(-1).last, true)
  assert.ok(sim.sent.filter((m) => m.type === 'text').every((m) => m.interruptible === true && m.preemptible === true))
})

test('questions are worded by the model from the decided plan, with only redacted caller text', async () => {
  const llm = scriptedLLM(['Sorry to hear that. Who did they say they were? '])
  const sim = createSim({ llm })
  await sim.setup()
  await sim.say('I got a weird call and gave my email jo@x.com and 4 8 2 1 5')
  const [messages] = llm.calls
  assert.match(messages[0].content, /Reply plan \(probe\)/)
  assert.doesNotMatch(JSON.stringify(messages), /4 8 2 1|jo@x\.com/)
  assert.equal(messages.at(-1).role, 'user')
  assert.match(sim.lastTalk(), /Sorry to hear that\. Who did they say they were\?$/)
})

test('without a model, the template reply is spoken', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.say(BANK)
  assert.match(sim.lastTalk(), /back of your card/)
})

test('model error, slow first token, or an unsafe sentence: the template question is used and counted', async () => {
  for (const llmOf of [
    () => scriptedLLM([], { fail: 'boom' }),
    (clock) => scriptedLLM(['Too late. '], { clock, msPerToken: 5000 }),
    () => scriptedLLM(['Please read me the code they sent you. ']),
  ]) {
    const sim = createSim()
    sim.session.llm = llmOf(sim.clock)
    await sim.setup()
    await sim.say(VAGUE)
    await sim.clock.advance(2600)
    assert.match(sim.lastTalk(), /Who did they say they were\?/, 'template spoken')
    assert.doesNotMatch(sim.lastTalk(), /read me the code|Too late/)
    sim.session.close()
    assert.equal(sim.logs.at(-1).fallbacks, 1)
  }
})

test('digits in a model reply are never spoken', async () => {
  const sim = createSim({ llm: scriptedLLM(['Call 1 800 555 0100 to report it. ']) })
  await sim.setup()
  await sim.say(VAGUE)
  assert.doesNotMatch(sim.lastTalk(), /\d{3}/)
})

test('the model understands words no keyword rule knows: a code request said another way', async () => {
  const calls = []
  const nlu = async (question, text) => { calls.push({ question, text }); return ['claim_bank', 'asked_code', 'not_a_label'] }
  const sim = createSim({ nlu })
  await sim.setup()
  await sim.say('A lady from the fraud people wanted what my phone just showed me')
  assert.match(sim.lastTalk(), /don't share that code.*someone pretending to be your bank/)
  assert.match(calls[0].question, /Who called you/)
  sim.session.close()
  assert.ok(sim.logs.at(-1).replyMedianMs !== undefined)
})

test('slow or failing understanding falls back to the keyword rules within the time limit', async () => {
  for (const nluOf of [(clock) => () => new Promise((r) => clock.setTimeout(() => r(['asked_code']), 5000)), () => async () => { throw new Error('down') }]) {
    const sim = createSim()
    sim.session.nlu = nluOf(sim.clock)
    await sim.setup()
    await sim.say(VAGUE)
    await sim.clock.advance(2000)
    assert.match(sim.lastTalk(), /^Okay\. Who did they say they were\?/)
    assert.equal(sim.talks().length, 1)
  }
})

test('a short filler is spoken at once while the model listens; the reply time counts the answer, not the filler', async () => {
  const sim = createSim()
  sim.session.nlu = () => new Promise((r) => sim.clock.setTimeout(() => r([]), 400))
  await sim.setup()
  await sim.say(VAGUE)
  assert.equal(sim.sent[0].token, 'Okay. ', 'filler before the model answered')
  await sim.clock.advance(500)
  assert.match(sim.lastTalk(), /^Okay\. Who did they say they were\?/)
  sim.session.close()
  assert.equal(sim.logs.at(-1).replyMedianMs, 400)
})

test('no filler before a goodbye or a red flag the keyword rules heard', async () => {
  const sim = createSim({ nlu: async () => [] })
  await sim.setup()
  await sim.say(BANK)
  assert.match(sim.lastTalk(), /^Stop there/)
  await sim.say('No, that is all, bye.')
  assert.match(sim.lastTalk(), /^You're welcome/)
})

test('a second final prompt during understanding is joined with the first into one caller turn', async () => {
  const seen = []
  const sim = createSim()
  sim.session.nlu = (q, text) => { seen.push(text); return new Promise((r) => sim.clock.setTimeout(() => r([]), 300)) }
  await sim.setup()
  await sim.say('My grandson called.')
  await sim.clock.advance(100)
  await sim.say('He needs money for a lawyer tonight.')
  await sim.clock.advance(1000)
  assert.equal(sim.talks().length, 1, 'one answer for both prompts')
  assert.match(seen.at(-1), /grandson called\. He needs money/)
  assert.match(sim.lastTalk(), /keep it secret/)
})

test('live view events carry redacted text, signals, the verdict and the reply time', async () => {
  const events = []
  const sim = createSim({ emit: (e) => events.push(e) })
  await sim.setup()
  await sim.say('My bank wanted the code 4821 they texted me')
  const caller = events.find((e) => e.type === 'caller')
  assert.doesNotMatch(caller.text, /4821/)
  assert.ok(caller.signals.includes('asked_code'))
  const agent = events.find((e) => e.type === 'agent')
  assert.equal(agent.verdict, 'likely_scam')
  assert.equal(typeof agent.replyMs, 'number')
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
  sim.session.llm = scriptedLLM(['one two three four five six seven eight. ', 'They said Microsoft. '], { clock: sim.clock, msPerToken: 300 })
  await sim.setup()
  await sim.say('I got a weird call')
  await sim.clock.advance(700)
  await sim.say('They said they were from Microsoft')
  await sim.clock.advance(5000)
  const tokens = sim.sent.filter((m) => m.type === 'text').map((m) => m.token).join('')
  assert.doesNotMatch(tokens, /eight/)
  assert.match(sim.lastTalk(), /They said Microsoft\./)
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

test('a red flag the keyword rules hear skips the model, so the protective sentence is not delayed', async () => {
  let asked = 0
  const sim = createSim({ nlu: () => { asked += 1; return new Promise(() => {}) } })
  await sim.setup()
  await sim.say(BANK)
  assert.equal(asked, 0)
  assert.match(sim.lastTalk(), /^Stop there/)
})

test('a bare "hi" before the story is not answered; it joins the next words', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.say('Hi.')
  assert.equal(sim.talks().length, 0)
  await sim.say('Someone from my bank asked for the code they texted me')
  assert.equal(sim.talks().length, 1)
  assert.match(sim.lastTalk(), /^Stop there/)
  await sim.clock.advance(60000)
  assert.ok(sim.talks().length >= 2, 'silence handling still works after a bare hi')
})

test('labels that arrive after the time limit join the next turn, so a late code request still counts', async () => {
  const sim = createSim()
  sim.session.nlu = () => new Promise((r) => sim.clock.setTimeout(() => r(['claim_bank', 'asked_code']), 2500))
  await sim.setup()
  await sim.say('A lady called and wanted something off my phone')
  await sim.clock.advance(1900)
  assert.match(sim.lastTalk(), /Who did they say they were\?/)
  await sim.clock.advance(1000)
  sim.session.nlu = async () => []
  await sim.say('What should I do?')
  assert.match(sim.lastTalk(), /someone pretending to be your bank/)
})

test('silence after the greeting: no nudge while the greeting is still being spoken', async () => {
  const sim = createSim()
  await sim.setup()
  await sim.clock.advance(20000)
  assert.doesNotMatch(sim.talks().join(' '), /still there/)
  await sim.clock.advance(6000)
  assert.match(sim.lastTalk(), /still there/)
})

test('an acknowledgement that adds facts is dropped; the fixed question is spoken', async () => {
  const sim = createSim({ llm: scriptedLLM(['They said he would never understand. Did they ask you to keep it secret, or not to call anyone else? ']) })
  await sim.setup()
  await sim.say('My grandson called me crying, he needs money for a lawyer.')
  assert.doesNotMatch(sim.lastTalk(), /understand/)
  assert.match(sim.lastTalk(), /keep it secret/)
})

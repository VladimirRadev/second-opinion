import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker, { CallSession, Guard } from '../src/worker.js'
import { CANNOT_JOIN, JOIN_GREETING, LOST_MODEL } from '../src/dialogue.js'
import { signatureFor, hashCaller } from '../src/twilio.js'
import { openSocket } from './sim.js'

const HOST = 'https://second-opinion.example.workers.dev'
const TOKEN = 'test-auth-token'

function memStorage() {
  const m = new Map()
  return {
    get: async (k) => m.get(k),
    put: async (k, v) => { m.set(k, v) },
    delete: async (k) => m.delete(k),
    list: async ({ prefix = '' } = {}) => new Map([...m].filter(([k]) => k.startsWith(prefix))),
    map: m,
  }
}

function makeEnv(extra = {}) {
  const forwarded = []
  const guardStorage = memStorage()
  const env = { TWILIO_AUTH_TOKEN: TOKEN, CALLER_HASH_SALT: 'salt', ADMIN_TOKEN: 'admin', ...extra }
  const guard = new Guard({ storage: guardStorage }, env)
  env.GUARD = { idFromName: (n) => n, get: () => ({ fetch: (u, init) => guard.fetch(new Request(u, init)) }) }
  env.CALLS = { idFromName: (n) => `id:${n}`, get: (id) => ({ fetch: async (req) => { forwarded.push({ id, url: req.url }); return new Response('forwarded') } }) }
  return { env, forwarded, guardStorage, guard }
}

async function twilioPost(env, path, params, { badSig = false } = {}) {
  const url = `${HOST}${path}`
  const sig = badSig ? 'AAAAAAAAAAAAAAAAAAAAAAAAAAA=' : await signatureFor(TOKEN, url, params)
  return worker.fetch(new Request(url, { method: 'POST', headers: { 'X-Twilio-Signature': sig, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() }), env)
}

const CALL = { CallSid: 'CA123', From: '+14155550100', To: '+14155550199', AccountSid: 'AC1' }

test('health check answers', async () => {
  const r = await worker.fetch(new Request(`${HOST}/health`), makeEnv().env)
  assert.equal(r.status, 200)
})

test('voice webhook: unsigned or wrongly signed requests are refused', async () => {
  const { env } = makeEnv()
  assert.equal((await twilioPost(env, '/twilio/voice', CALL, { badSig: true })).status, 403)
  const unsigned = await worker.fetch(new Request(`${HOST}/twilio/voice`, { method: 'POST', body: 'CallSid=CA1' }), env)
  assert.equal(unsigned.status, 403)
})

test('voice webhook: signed call gets ConversationRelay TwiML for this call; only a hash of the number is stored', async () => {
  const { env, guardStorage } = makeEnv()
  const r = await twilioPost(env, '/twilio/voice', CALL)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'text/xml')
  const xml = await r.text()
  assert.match(xml, /<ConversationRelay url="wss:\/\/second-opinion.example.workers.dev\/relay\?call=CA123&amp;mode=door"/)
  assert.match(xml, /action="https:\/\/second-opinion.example.workers.dev\/twilio\/connect-action"/)
  assert.match(xml, /welcomeGreeting="This is Second Opinion, an automated helper/)
  const keys = [...guardStorage.map.keys()].join(' ')
  assert.doesNotMatch(keys, /4155550100/)
  assert.match(keys, new RegExp(await hashCaller('salt', '+14155550100')))
})

test('the call mode: phone callers get the door greeting, the page chooses, and a merged call opens the ears', async () => {
  const { env } = makeEnv()
  const twiml = async (extra) => (await twilioPost(env, '/twilio/voice', { ...CALL, ...extra })).text()
  const phone = await twiml({ mode: 'join' })
  assert.match(phone, /mode=door/); assert.match(phone, /press merge calls now/)
  for (const a of ['welcomeGreetingInterruptible="dtmf"', 'reportInputDuringAgentSpeech="any"', 'dtmfDetection="true"']) assert.ok(phone.includes(a), `${a}: key 1 must count while the greeting is still spoken`)
  const solo = await twiml({ From: 'client:web-1' })
  assert.match(solo, /mode=solo/); assert.match(solo, /Who called you, and what did they want/)
  const join = await twiml({ From: 'client:web-2', mode: 'join' })
  assert.match(join, /mode=join/)
  assert.doesNotMatch(join, /welcomeGreeting="/, 'Twilio must not announce the line before it knows that the model answers')
  for (const a of ['interruptible="none"', 'reportInputDuringAgentSpeech="any"', 'partialPrompts="true"', 'speechModel="flux"']) assert.ok(join.includes(a), a)
})

test('a caller over the daily cap hears a short message and the call hangs up', async () => {
  const { env } = makeEnv({ MAX_CALLS_PER_CALLER_PER_DAY: '2' })
  await twilioPost(env, '/twilio/voice', CALL)
  await twilioPost(env, '/twilio/voice', CALL)
  const xml = await (await twilioPost(env, '/twilio/voice', CALL)).text()
  assert.match(xml, /<Say>You&apos;ve reached today&apos;s limit/)
  assert.match(xml, /<Hangup\/>/)
  assert.doesNotMatch(xml, /ConversationRelay/)
})

test('old daily counters are deleted', async () => {
  const { env, guardStorage, guard } = makeEnv()
  await guardStorage.put('cap:2020-01-01:abc', 3)
  guard.now = () => Date.parse('2026-12-04T10:00:00Z')
  await twilioPost(env, '/twilio/voice', CALL)
  assert.equal(guardStorage.map.has('cap:2020-01-01:abc'), false)
})

test('connect action hangs up when the relay session ends', async () => {
  const { env } = makeEnv()
  const xml = await (await twilioPost(env, '/twilio/connect-action', { ...CALL, SessionStatus: 'ended' })).text()
  assert.match(xml, /<Response><Hangup\/><\/Response>/)
})

test('relay WebSocket: needs an upgrade and a valid signature, then goes to this call\'s Durable Object', async () => {
  const { env, forwarded } = makeEnv()
  const url = `${HOST}/relay?call=CA123`
  assert.equal((await worker.fetch(new Request(url), env)).status, 426)
  const bad = await worker.fetch(new Request(url, { headers: { Upgrade: 'websocket', 'X-Twilio-Signature': 'nope' } }), env)
  assert.equal(bad.status, 403)
  const sig = await signatureFor(TOKEN, 'wss://second-opinion.example.workers.dev/relay?call=CA123', {})
  const ok = await worker.fetch(new Request(url, { headers: { Upgrade: 'websocket', 'X-Twilio-Signature': sig } }), env)
  assert.equal(await ok.text(), 'forwarded')
  assert.deepEqual(forwarded.map((f) => f.id), ['id:CA123'])
})

test('usage alarm pauses the line and suspends the Twilio subaccount when configured', async () => {
  const { env } = makeEnv({ TWILIO_ACCOUNT_SID: 'ACsub', SUSPEND_ON_ALARM: 'true' })
  const calls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (u, init) => { calls.push({ u: String(u), init }); return new Response('{}') }
  try {
    assert.equal((await twilioPost(env, '/twilio/usage-alarm', { AccountSid: 'ACsub', UsageTriggerSid: 'UT1', CurrentValue: '5.01' })).status, 200)
  } finally { globalThis.fetch = realFetch }
  assert.equal(calls[0].u, 'https://api.twilio.com/2010-04-01/Accounts/ACsub.json')
  assert.equal(calls[0].init.body.toString(), 'Status=suspended')
  assert.equal(calls[0].init.headers.Authorization, `Basic ${btoa(`ACsub:${TOKEN}`)}`)
  const xml = await (await twilioPost(env, '/twilio/voice', CALL)).text()
  assert.match(xml, /<Say>Second Opinion is paused/)
})

test('admin endpoint needs the admin token and can unpause the line', async () => {
  const { env } = makeEnv()
  await twilioPost(env, '/twilio/usage-alarm', { AccountSid: 'AC1' })
  assert.equal((await worker.fetch(new Request(`${HOST}/admin/guard`), env)).status, 403)
  const auth = { Authorization: 'Bearer admin' }
  assert.equal((await (await worker.fetch(new Request(`${HOST}/admin/guard`, { headers: auth }), env)).json()).kill, true)
  await worker.fetch(new Request(`${HOST}/admin/guard`, { method: 'POST', headers: auth, body: JSON.stringify({ kill: false }) }), env)
  assert.match(await (await twilioPost(env, '/twilio/voice', CALL)).text(), /ConversationRelay/)
})

test('a daily usage alarm pauses the line until the next UTC day; a one-off alarm stays', async () => {
  for (const [recurring, pausedNextDay] of [['daily', false], ['', true]]) {
    const { env, guard } = makeEnv()
    guard.now = () => Date.parse('2027-02-05T23:00:00Z')
    await twilioPost(env, '/twilio/usage-alarm', { AccountSid: 'AC1', Recurring: recurring })
    assert.match(await (await twilioPost(env, '/twilio/voice', CALL)).text(), /<Say>Second Opinion is paused/)
    guard.now = () => Date.parse('2027-02-06T00:05:00Z')
    const xml = await (await twilioPost(env, '/twilio/voice', CALL)).text()
    assert.equal(/<Say>Second Opinion is paused/.test(xml), pausedNextDay, `Recurring=${recurring}`)
  }
})

test('a daily alarm never shortens a pause set by hand, and never suspends the account', async () => {
  const calls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (u, init) => { calls.push(u); return new Response('{}') }
  const { env, guard } = makeEnv({ SUSPEND_ON_ALARM: 'true' })
  const auth = { Authorization: 'Bearer admin' }
  guard.now = () => Date.parse('2027-02-05T10:00:00Z')
  try {
    await worker.fetch(new Request(`${HOST}/admin/guard`, { method: 'POST', headers: auth, body: JSON.stringify({ kill: true }) }), env)
    await twilioPost(env, '/twilio/usage-alarm', { AccountSid: 'AC1', Recurring: 'daily' })
  } finally { globalThis.fetch = realFetch }
  assert.equal(calls.length, 0)
  guard.now = () => Date.parse('2027-02-06T00:05:00Z')
  assert.match(await (await twilioPost(env, '/twilio/voice', CALL)).text(), /<Say>Second Opinion is paused/)
})

test('admin status shows a daily alarm pause as over on the next UTC day', async () => {
  const { env, guard } = makeEnv()
  guard.now = () => Date.parse('2027-02-05T23:00:00Z')
  await twilioPost(env, '/twilio/usage-alarm', { AccountSid: 'AC1', Recurring: 'daily' })
  const status = async () => (await (await worker.fetch(new Request(`${HOST}/admin/guard`, { headers: { Authorization: 'Bearer admin' } }), env)).json()).kill
  assert.equal(await status(), true)
  guard.now = () => Date.parse('2027-02-06T00:05:00Z')
  assert.equal(await status(), false)
})

test('unknown paths are 404', async () => {
  assert.equal((await worker.fetch(new Request(`${HOST}/nope`), makeEnv().env)).status, 404)
})

const WEB = { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_API_KEY_SID: 'SK1', TWILIO_API_KEY_SECRET: 'sec', TWILIO_TWIML_APP_SID: 'AP1', WEB_CALLS_PER_DAY: '3', PHONE_NUMBER: '+15555550123' }
const tokenReq = (env, { ip = '203.0.113.7', origin = HOST } = {}) => worker.fetch(new Request(`${HOST}/token`, { method: 'POST', headers: { Origin: origin, 'CF-Connecting-IP': ip } }), env)

test('config tells the page whether browser calls and a phone number are available', async () => {
  const cfg = async (env) => (await worker.fetch(new Request(`${HOST}/config`), env)).json()
  assert.deepEqual(await cfg(makeEnv().env), { phone: null, browserCalls: false, greeting: (await cfg(makeEnv().env)).greeting })
  const on = await cfg(makeEnv(WEB).env)
  assert.equal(on.phone, '+15555550123'); assert.equal(on.browserCalls, true); assert.match(on.greeting, /^Hi, this is Second Opinion/)
})

test('browser token: only from our own page, only when configured, capped per IP and per day, IP stored as a hash', async () => {
  assert.equal((await tokenReq(makeEnv().env)).status, 503)
  const { env, guardStorage } = makeEnv({ ...WEB, MAX_CALLS_PER_CALLER_PER_DAY: '2' })
  assert.equal((await tokenReq(env, { origin: 'https://evil.example' })).status, 403)
  const r = await tokenReq(env)
  assert.equal(r.status, 200)
  const { token, identity } = await r.json()
  assert.match(identity, /^web-[0-9a-f]{8}$/)
  assert.equal(JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).grants.voice.outgoing.application_sid, 'AP1')
  assert.equal((await tokenReq(env)).status, 200)
  assert.equal((await tokenReq(env)).status, 429, 'per-IP cap')
  assert.equal((await tokenReq(env, { ip: '198.51.100.1' })).status, 200)
  assert.equal((await tokenReq(env, { ip: '198.51.100.2' })).status, 429, 'daily cap for all browser calls')
  assert.doesNotMatch([...guardStorage.map.keys()].join(' '), /203\.0\.113\.7/)
})

test('browser token is refused while the line is paused', async () => {
  const { env, guard } = makeEnv(WEB)
  await guard.fetch(new Request('https://guard/kill', { method: 'POST', body: JSON.stringify({ on: true }) }))
  const r = await tokenReq(env)
  assert.equal(r.status, 429)
  assert.match((await r.json()).error, /paused/)
})

test('live view: websocket only, only for a real-looking CallSid, routed to that call', async () => {
  const { env, forwarded } = makeEnv()
  const sid = `CA${'a1'.repeat(16)}`
  assert.equal((await worker.fetch(new Request(`${HOST}/live?call=${sid}`), env)).status, 426)
  assert.equal((await worker.fetch(new Request(`${HOST}/live?call=CAxyz`, { headers: { Upgrade: 'websocket' } }), env)).status, 403)
  await worker.fetch(new Request(`${HOST}/live?call=${sid}`, { headers: { Upgrade: 'websocket' } }), env)
  assert.equal(forwarded.at(-1).id, `id:${sid}`)
})

// Runs the real CallSession and returns everything the line said to Twilio.
const pause = () => new Promise((r) => setTimeout(r, 25))
const relayUrl = (mode) => new Request(`${HOST}/relay?call=CA1&mode=${mode}`)
async function relay(env, mode, { says = [] } = {}) {
  const session = new CallSession({ id: 'abcdef0123456789' }, env), s = openSocket(session, relayUrl(mode))
  s.say({ type: 'setup', connectionType: 'initial' }); await pause()
  for (const t of says) { s.say({ type: 'prompt', voicePrompt: t, last: true }); await pause() }
  session.session.close()
  return s.talks()
}
const model = (answer = 'code') => { const ai = { asked: 0, run: async () => { ai.asked++; if (answer instanceof Error) throw answer; return { response: { ask: answer } } } }; return ai }

test('a merged call from the page: announced when the model answers, refused when there is none, when it fails and when the day\'s allowance is used up', async () => {
  assert.deepEqual(await relay(makeEnv({ AI: model() }).env, 'join'), [JOIN_GREETING])
  assert.deepEqual(await relay(makeEnv().env, 'join'), [CANNOT_JOIN])
  assert.deepEqual(await relay(makeEnv({ AI: model(), NLU_MODEL: 'off' }).env, 'join'), [CANNOT_JOIN])
  assert.deepEqual(await relay(makeEnv({ AI: model(new Error('4006: you have used up your daily free allocation of 10,000 neurons')) }).env, 'join'), [CANNOT_JOIN])
})

test('the daily limit for merged calls counts the questions to the model, refuses the next call without asking, and ends with the UTC day', async () => {
  const AI = model('none'), { env, guard } = makeEnv({ AI, JOIN_QUESTIONS_PER_DAY: '3' })
  let day = '2027-02-05T23:00:00Z'; guard.now = () => Date.parse(day)
  AI.run = async () => { AI.asked++; return { response: { ask: AI.asked === 1 ? 'code' : 'none' } } }
  assert.deepEqual(await relay(env, 'join', { says: ['Good morning, this is your bank calling you.', 'We saw a strange payment on your account.'] }), [JOIN_GREETING])
  assert.equal(AI.asked, 3)
  assert.deepEqual(await relay(env, 'join'), [CANNOT_JOIN]); assert.equal(AI.asked, 3)
  const auth = { headers: { Authorization: 'Bearer admin' } }
  assert.equal((await (await worker.fetch(new Request(`${HOST}/admin/guard`, auth), env)).json()).joinQuestionsToday, 3)
  day = '2027-02-06T00:05:00Z'; AI.asked = 0
  assert.deepEqual(await relay(env, 'join'), [JOIN_GREETING])
})

test('a pause by hand also stops merged calls', async () => {
  const { env, guard } = makeEnv({ AI: model() })
  await guard.fetch(new Request('https://guard/kill', { method: 'POST', body: JSON.stringify({ on: true }) }))
  assert.deepEqual(await relay(env, 'join'), [CANNOT_JOIN])
})

test('review 8: a failed session is told to the caller with the safe rule before the line hangs up; an ended one just hangs up', async () => {
  const { env } = makeEnv(), xml = async (p) => (await twilioPost(env, '/twilio/connect-action', { ...CALL, ...p })).text()
  assert.match(await xml({ SessionStatus: 'failed', ErrorCode: '64105', ErrorMessage: 'WebSocket Ended' }), /<Response><Say>This is Second Opinion\. My connection has failed.*Do not read out any code and do not pay anything on this call\. Hang up and call your bank on the number on your card\.<\/Say><Hangup\/><\/Response>/)
  for (const s of ['ended', 'completed']) assert.match(await xml({ SessionStatus: s }), /<Response><Hangup\/><\/Response>/)
})

test('connect-action and usage-alarm refuse requests that Twilio did not sign', async () => {
  const { env } = makeEnv()
  assert.equal((await twilioPost(env, '/twilio/connect-action', CALL, { badSig: true })).status, 403)
  assert.equal((await twilioPost(env, '/twilio/usage-alarm', { AccountSid: 'AC1' }, { badSig: true })).status, 403)
  assert.match(await (await twilioPost(env, '/twilio/voice', CALL)).text(), /ConversationRelay/, 'the line is not paused')
})

test('the admin route stays closed when no admin token is set', async () => {
  const { env } = makeEnv({ ADMIN_TOKEN: undefined })
  for (const a of [{}, { Authorization: 'Bearer undefined' }]) assert.equal((await worker.fetch(new Request(`${HOST}/admin/guard`, { headers: a }), env)).status, 403)
})

test('review 9: what the line says while the socket is down is said after the reconnect, and the call goes on where it was', async (t) => {
  let answer; const AI = { run: (_, { messages }) => /six digit code to your phone/.test(messages.at(-1).content) ? Promise.resolve({ response: { ask: 'code' } }) : new Promise((r) => { answer = () => r({ response: { ask: 'code' } }) }) }
  const session = new CallSession({ id: 'abcdef0123456789' }, makeEnv({ AI }).env), a = openSocket(session, relayUrl('door'))
  t.after(() => session.session.close())
  a.say({ type: 'setup', connectionType: 'initial' }); a.say({ type: 'prompt', voicePrompt: "Hello? Ma'am, are you there? Who is that?", last: true }); await pause()
  a.say({ type: 'prompt', voicePrompt: 'When you get the text message just let me know the contents.', last: true }); await pause()
  a.drop(); answer(); await pause()
  const b = openSocket(session, relayUrl('door')); await pause(); assert.deepEqual(b.sent, [], 'nothing before the setup message')
  b.say({ type: 'setup', connectionType: 'reconnect', reconnectAttempt: 1 }); await pause()
  assert.match(b.talks()[0], /^Stop\. Do not read out that code\..*I am asking the caller/); assert.equal(b.talks().length, 1)
  assert.equal([...session.session.listener.warned.keys()].join(), 'code', 'the state of the call survived')
})

test('review 9: a Worker that was restarted resumes as a merged call, checks the model again and says how it stands', async () => {
  const REQUEST = 'My supervisor told you to read me the six digit code we texted you.'
  const resume = async (AI) => {
    const session = new CallSession({ id: 'abcdef0123456789' }, makeEnv({ AI }).env), s = openSocket(session, relayUrl('door'))
    s.say({ type: 'setup', connectionType: 'reconnect', reconnectAttempt: 1 }); s.say({ type: 'prompt', voicePrompt: REQUEST, last: true }); await pause()
    const mode = session.session.mode; session.session.close(); return { mode, talks: s.talks() }
  }
  const ok = await resume(model()); assert.equal(ok.mode, 'join'); assert.match(ok.talks[0], /^Stop\. Do not read out that code/); assert.equal(ok.talks[1], JOIN_GREETING)
  const no = await resume(undefined); assert.equal(no.talks.at(-1), CANNOT_JOIN)
  // at once, not after the wait at the door; and even if the setup message is missing
  for (const first of [{ type: 'setup', connectionType: 'reconnect', reconnectAttempt: 1 }, { type: 'prompt', voicePrompt: 'Okay.', last: true }]) {
    const session = new CallSession({ id: 'abcdef0123456789' }, makeEnv({ AI: model() }).env), s = openSocket(session, relayUrl('door'))
    s.say(first); await pause(); const talks = s.talks(); session.session.close(); assert.deepEqual(talks, [JOIN_GREETING], first.type)
  }
})

test('a call whose socket is lost for good is closed after 15 seconds, one that comes back is not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const session = new CallSession({ id: 'abcdef0123456789' }, makeEnv({ AI: model() }).env), a = openSocket(session, relayUrl('door'))
  a.say({ type: 'setup', connectionType: 'initial' }); a.drop(); t.mock.timers.tick(10000)
  const b = openSocket(session, relayUrl('door')); b.say({ type: 'setup', connectionType: 'reconnect', reconnectAttempt: 1 }); t.mock.timers.tick(60000)
  assert.equal(session.session.closed, false)
  b.drop(); t.mock.timers.tick(14000); assert.equal(session.session.closed, false); t.mock.timers.tick(1100); assert.equal(session.session.closed, true)
})

test('at most three people can watch a call', () => {
  const session = new CallSession({ id: 'abcdef0123456789' }, makeEnv().env), view = () => openSocket(session, new Request(`${HOST}/live?call=CA1`)).server.closed
  assert.deepEqual([view(), view(), view(), view()], [undefined, undefined, undefined, 1008])
})

test('review 11: the page may use only its own share of the daily questions; phone calls keep the rest', async () => {
  const AI = model('none'), { env } = makeEnv({ AI, JOIN_QUESTIONS_PER_DAY: '10', JOIN_QUESTIONS_PAGE_PER_DAY: '3' })
  AI.run = async (_, { messages }) => { AI.asked++; return { response: { ask: /to your phone\. Please read it back/.test(messages.at(-1).content) ? 'code' : 'none' } } }
  assert.deepEqual(await relay(env, 'join', { says: ['Good morning, this is your bank calling you.', 'We saw a strange payment on your account.'] }), [JOIN_GREETING])
  assert.deepEqual(await relay(env, 'join'), [CANNOT_JOIN]); assert.equal(AI.asked, 3)
  const words = "Hello? Ma'am, are you there? Who is that?"
  assert.deepEqual(await relay(env, 'door', { says: [words] }), [JOIN_GREETING])
  const status = await (await worker.fetch(new Request(`${HOST}/admin/guard`, { headers: { Authorization: 'Bearer admin' } }), env)).json()
  assert.equal(status.joinQuestionsFromPageToday, 3); assert.equal(status.joinQuestionsToday, AI.asked)
})

test('review 11: a page call that reaches the share in the middle stops asking and says so; a phone call that has begun is finished', async (t) => {
  const AI = { asked: 0, run: async (_, { messages }) => { AI.asked++; return { response: { ask: /to your phone\. Please read it back/.test(messages.at(-1).content) ? 'code' : 'none' } } } }
  const says = ['Good morning, this is your bank calling you.', 'We saw a strange payment on your account.', 'It was nine hundred dollars, in another city.']
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const settle = async (ms = 0) => { t.mock.timers.tick(ms); for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)) }
  const talk = async (mode, first) => {
    const session = new CallSession({ id: 'abcdef0123456789' }, makeEnv({ AI, JOIN_QUESTIONS_PER_DAY: '2', JOIN_QUESTIONS_PAGE_PER_DAY: '2' }).env), s = openSocket(session, relayUrl(mode))
    s.say({ type: 'setup', connectionType: 'initial' }); await settle(0)
    for (const voicePrompt of [...first, ...says]) { s.say({ type: 'prompt', voicePrompt, last: true }); await settle(1500) }
    session.session.close(); return s.talks()
  }
  assert.deepEqual(await talk('join', []), [JOIN_GREETING, LOST_MODEL]); assert.equal(AI.asked, 2)
  AI.asked = 0; assert.deepEqual(await talk('door', ["Hello? Ma'am, are you there? Who is that?"]), [JOIN_GREETING]); assert.ok(AI.asked >= 4)
})

test('review 11: callers with a withheld number share a larger counter of their own', async () => {
  const { env } = makeEnv({ MAX_CALLS_PER_CALLER_PER_DAY: '2', WITHHELD_CALLS_PER_DAY: '4' })
  const ok = async (From) => /ConversationRelay/.test(await (await twilioPost(env, '/twilio/voice', { ...CALL, From })).text())
  assert.deepEqual([await ok('+266696687'), await ok('anonymous'), await ok('+7378742833'), await ok('Restricted'), await ok('+2562533')], [true, true, true, true, false])
  assert.deepEqual([await ok('+14155550100'), await ok('+14155550100'), await ok('+14155550100')], [true, true, false])
})

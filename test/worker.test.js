import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker, { CallSession, Guard } from '../src/worker.js'
import { CANNOT_JOIN, JOIN_GREETING } from '../src/dialogue.js'
import { signatureFor, hashCaller } from '../src/twilio.js'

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
  assert.match(phone, /mode=door/); assert.match(phone, /press merge calls now/); assert.match(phone, /interruptible="speech"/)
  const solo = await twiml({ From: 'client:web-1' })
  assert.match(solo, /mode=solo/); assert.match(solo, /Who called you, and what did they want/)
  const join = await twiml({ From: 'client:web-2', mode: 'join' })
  assert.match(join, /mode=join/)
  assert.doesNotMatch(join, /welcomeGreeting="/, 'Twilio must not announce the line before it knows that the model answers')
  for (const a of ['interruptible="none"', 'reportInputDuringAgentSpeech="speech"', 'partialPrompts="true"', 'speechModel="flux"']) assert.ok(join.includes(a), a)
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

// Runs the real CallSession with a stand-in for workerd's sockets and returns everything the line sent to Twilio.
async function relay(env, mode, { says = [] } = {}) {
  const sent = [], on = {}
  const socket = { accept() {}, send: (m) => sent.push(JSON.parse(m)), addEventListener: (k, f) => { on[k] = f } }
  const { Response: Real, WebSocketPair: pair } = globalThis
  globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = socket } }
  globalThis.Response = class extends Real { constructor(b, i) { super(b, i?.status === 101 ? {} : i) } }
  const session = new CallSession({ id: 'abcdef0123456789' }, env)
  try { session.fetch(new Request(`${HOST}/relay?call=CA1&mode=${mode}`)) } finally { Object.assign(globalThis, { Response: Real, WebSocketPair: pair }) }
  const pause = () => new Promise((r) => setTimeout(r, 25))
  on.message({ data: JSON.stringify({ type: 'setup' }) }); await pause()
  for (const t of says) { on.message({ data: JSON.stringify({ type: 'prompt', voicePrompt: t, last: true }) }); await pause() }
  session.session.close()
  return sent.filter((m) => m.type === 'text' && m.token).map((m) => m.token)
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

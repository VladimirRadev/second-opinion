import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker, { Guard } from '../src/worker.js'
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
  const r = await worker.fetch(new Request(`${HOST}/`), makeEnv().env)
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
  assert.match(xml, /<ConversationRelay url="wss:\/\/second-opinion.example.workers.dev\/relay\?call=CA123"/)
  assert.match(xml, /action="https:\/\/second-opinion.example.workers.dev\/twilio\/connect-action"/)
  assert.match(xml, /welcomeGreeting="Hi, this is Second Opinion/)
  const keys = [...guardStorage.map.keys()].join(' ')
  assert.doesNotMatch(keys, /4155550100/)
  assert.match(keys, new RegExp(await hashCaller('salt', '+14155550100')))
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

test('unknown paths are 404', async () => {
  assert.equal((await worker.fetch(new Request(`${HOST}/nope`), makeEnv().env)).status, 404)
})

// The whole phone path as Twilio plays it: signed webhook, TwiML, signed WebSocket, setup, prompts, config, five minutes of a merged call.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker, { CallSession, Guard } from '../src/worker.js'
import { signatureFor } from '../src/twilio.js'
import { DOOR_GREETING, JOIN_GREETING, LEAVING } from '../src/dialogue.js'
import { openSocket, validateOutgoing } from './sim.js'

const HOST = 'https://second-opinion.example.workers.dev', TOKEN = 'test-auth-token'

test('phone call: door, merge, announcement, four minutes of talk, a request near the end, goodbye, hang-up', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2027-02-05T15:00:00Z') })
  const asked = [], AI = { run: async (_, { messages }) => { const q = messages.at(-1).content; asked.push(q); return { response: { ask: /six digit code to your phone\. Please read/.test(q) || /what the screen shows/.test(q) ? 'code' : 'none' } } } }
  const m = new Map(), storage = { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v) }, delete: async (k) => m.delete(k), list: async ({ prefix }) => new Map([...m].filter(([k]) => k.startsWith(prefix))) }
  const env = { TWILIO_AUTH_TOKEN: TOKEN, CALLER_HASH_SALT: 'salt', AI }, guard = new Guard({ storage }, env); let session, socket
  env.GUARD = { idFromName: (n) => n, get: () => ({ fetch: (u, i) => guard.fetch(new Request(u, i)) }) }
  env.CALLS = { idFromName: (n) => n, get: () => ({ fetch: async (r) => { session ??= new CallSession({ id: 'abcdef0123456789' }, env); socket = openSocket(session, r); return new Response('open') } }) }
  const t0 = Date.now(), at = () => (Date.now() - t0) / 1000, said = []
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); for (const x of socket?.sent.splice(0) ?? []) { validateOutgoing(x); said.push({ at: at(), ...x }) } }
  const until = async (s) => { while (Date.now() - t0 < s * 1000) { t.mock.timers.tick(250); await settle() } }
  const twilio = async (msg) => { socket.say(msg); await settle() }
  const hear = (voicePrompt, last = true) => twilio({ type: 'prompt', voicePrompt, lang: 'en-US', last })
  const post = async (path, p) => (await worker.fetch(new Request(HOST + path, { method: 'POST', headers: { 'X-Twilio-Signature': await signatureFor(TOKEN, HOST + path, p), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(p).toString() }), env)).text()

  // The person is on a call, presses "Add call" and dials us.
  const CALL = { CallSid: 'CA00000000000000000000000000000001', From: '+14155550100', To: '+16812215154', AccountSid: 'AC1', Direction: 'inbound', CallStatus: 'ringing' }
  const twiml = await post('/twilio/voice', CALL); assert.ok(twiml.includes(`welcomeGreeting="${DOOR_GREETING}"`))
  const url = /ConversationRelay url="([^"]+)"/.exec(twiml)[1].replace(/&amp;/g, '&')
  await worker.fetch(new Request(url.replace('wss:', 'https:'), { headers: { Upgrade: 'websocket', 'X-Twilio-Signature': await signatureFor(TOKEN, url, {}) } }), env)
  await twilio({ type: 'setup', sessionId: 'VX1', accountSid: 'AC1', callSid: CALL.CallSid, from: CALL.From, to: CALL.To, direction: 'inbound', callType: 'PSTN', callStatus: 'RINGING', customParameters: {}, connectionType: 'initial' })
  await until(4); await hear('Okay.')
  // Merged at 8 seconds; the stranger speaks. Speech over our voice makes Twilio send "interrupt" first, then the words.
  await until(9); await twilio({ type: 'interrupt', utteranceUntilInterrupt: 'If you are alone,', durationUntilInterruptMs: 7600 }); await hear("Hello? Ma'am, are you there? Who is that?")
  assert.deepEqual(said.map((x) => x.type), ['config', 'text']); assert.equal(said[1].token, JOIN_GREETING); assert.equal(asked.length, 2, 'the check, then the words heard so far')
  const TALK = ['This is the fraud department of your bank.', 'Somebody is trying to take nine hundred dollars from you.', 'Oh dear, that was not me.', 'Stay calm, I am here to help you.', 'What do I have to do now?', 'First we look at the last payments together.']
  for (let s = 20, i = 0; s < 210; s += 10, i++) { await until(s); const line = TALK[i % TALK.length], half = line.split(' ').slice(0, 3).join(' '); await hear(half, false); await until(s + 2); await hear(line, false); await hear(line) }
  assert.deepEqual(said.slice(2), [], 'three and a half minutes of talk without a request: not one word, no nudge, no goodbye')
  assert.equal(session.session.closed, false)

  // Minute four: a request in roundabout words (the model), then a plain one (the rules).
  await until(212); await hear('Now open the message and tell me quietly', false); await hear('Now open the message and tell me quietly what the screen shows.', false)
  assert.match(said[2].token, /^Stop\. Do not read out that code\./); assert.equal(said[2].interruptible, false); assert.equal(said[2].preemptible, false); assert.ok(said[2].at < 213)
  await until(226); await hear("Ma'am, please read me the six digit code we texted you.")
  assert.match(said[3].token, /This is the second time I say it/)

  await until(300)
  assert.deepEqual(said.slice(4).map((x) => x.token ?? x.type), [LEAVING, 'end']); assert.equal(Math.round(said[4].at), 240); assert.equal(said[4].interruptible, false)
  assert.match(await post('/twilio/connect-action', { ...CALL, SessionStatus: 'ended', HandoffData: said[5].handoffData }), /<Response><Hangup\/><\/Response>/)
  socket.drop(); await until(320); assert.equal(session.session.closed, true)
  assert.ok(asked.length < 60, `${asked.length} questions`)
})

test('phone call: a person who is alone presses one while the greeting is still spoken', async () => {
  const session = new CallSession({ id: 'abcdef0123456789' }, {}), s = openSocket(session, new Request(`${HOST}/relay?call=CA1&mode=door`))
  s.say({ type: 'setup', connectionType: 'initial' }); s.say({ type: 'dtmf', digit: '1' }); await new Promise((r) => setTimeout(r, 25))
  assert.match(s.talks().join(' '), /What did they want from you\?$/); session.session.close()
})

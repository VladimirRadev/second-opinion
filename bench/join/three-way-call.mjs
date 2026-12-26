#!/usr/bin/env node
// The merged call without a phone: a Twilio conference plays the operator's bridge, two legs play recorded synthetic voices
// (a stranger and the person), and our line joins as the third participant. Every leg is recorded with two channels: what the
// leg said, and what it heard. No phone number is called: our account may not dial US numbers (Twilio error 21216, 26 Dec 2026),
// so the line is reached through its TwiML app. The caller is a phone number, not a browser, so the Worker does what it does for
// a phone. NOT covered: the way through an operator into our number, the merge button of a real phone, sound in a real room.
//   node bench/join/three-way-call.mjs <twilio.json> <previewUrl> <peopleAppSid> <lineAppSid> <outDir> scam|honest|alone
// <previewUrl>/t26/ must serve the voices and idle.xml (<Response><Play>a short silence, it answers the call</Play><Pause length="170"/></Response>).
import { readFileSync, writeFileSync } from 'node:fs'

const [credsFile, base, app, lineApp, outDir, kind] = process.argv.slice(2)
const creds = JSON.parse(readFileSync(credsFile, 'utf8')), OUR = creds.phone_number
const api = async (method, path, params) => {
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${creds.account_sid}${path}`, {
    method, headers: { Authorization: `Basic ${btoa(`${creds.account_sid}:${creds.auth_token}`)}` }, body: params && new URLSearchParams(params),
  })
  const body = r.status === 204 ? {} : await r.json()
  if (!r.ok) throw new Error(`${method} ${path.replace(/AC\w+/, 'AC…')} ${r.status} ${body.code} ${body.message}`)
  return body
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const t0 = Date.now(), log = [], at = () => +((Date.now() - t0) / 1000).toFixed(2)
const note = (what, extra = {}) => { log.push({ t: at(), what, ...extra }); console.log(`${at().toFixed(2).padStart(6)} s  ${what} ${Object.values(extra).join(' | ')}`) }
const until = async (what, f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(150)) { const v = await f(); if (v) return v } throw new Error(`waited in vain for: ${what}`) }
const RECORD = { Record: 'true', RecordingChannels: 'dual', RecordingTrack: 'both', Trim: 'do-not-trim', TimeLimit: '180' }
const wavSeconds = (name) => (readFileSync(`${outDir}/../voices/${name}.wav`).length - 78) / 16000
const legs = {} // name -> { call, end }: the leg in the conference, and the far end that speaks
const events = []
let live = null
const heardFrom = (n, test) => events.slice(n).find(test)

async function say(who, name) {
  await api('POST', `/Calls/${legs[who].end}.json`, { Twiml: `<Response><Play>${base}/t26/${name}.wav</Play><Pause length="170"/></Response>` })
  note(`${who} says`, { name }); await wait(wavSeconds(name) * 1000)
}
// Follows what the line hears and says, with the CallSid of the call that reached our number.
async function watch(from) {
  const call = await until('the call at our line', async () => (await api('GET', '/Calls.json?PageSize=10')).calls.find((c) => c.to === lineApp && ['ringing', 'in-progress'].includes(c.status) && Date.parse(c.date_created) >= from - 3000))
  legs.arrived = { call: call.sid }
  live = new WebSocket(`${base.replace('http', 'ws')}/live?call=${call.sid}`)
  live.onmessage = (m) => { const e = JSON.parse(m.data); events.push(e); note(`LINE ${e.type}${e.kind ? `/${e.kind}` : ''}`, { text: e.text ?? '', ...(e.by ? { by: `${e.warned} by ${e.by}, ${e.replyMs} ms` } : {}) }) }
}
const agent = (n, test, ms) => until('the line to speak', () => heardFrom(n, (e) => e.type === 'agent' && test(e)), ms)

const room = `so-test-${kind}-${t0}`
async function join(name, to, extra = {}) {
  const p = await api('POST', `/Conferences/${room}/Participants.json`, { From: OUR, To: to, Label: name, Beep: 'false', WaitUrl: '', StartConferenceOnEnter: 'true', EndConferenceOnExit: 'false', ...RECORD, ...extra })
  legs[name] = { call: p.call_sid, room: p.conference_sid }; note(`${name} joins`, { sid: p.call_sid })
  await until(`${name} to answer`, async () => (await api('GET', `/Calls/${p.call_sid}.json`)).status === 'in-progress')
  if (name !== 'line') legs[name].end = (await until(`the far end of ${name}`, async () => (await api('GET', '/Calls.json?Status=in-progress&PageSize=50')).calls.find((c) => c.to === to.slice(4) && !Object.values(legs).some((l) => l.end === c.sid)))).sid
  note(`${name} is on the line`)
}
const hold = async (name, on) => { await api('POST', `/Conferences/${legs[name].room}/Participants/${legs[name].call}.json`, { Hold: String(on), HoldUrl: `${base}/t26/idle.xml`, HoldMethod: 'GET' }); note(on ? `${name} is put on hold` : `MERGE: ${name} is back`) }
const hangUp = async (name) => { await api('POST', `/Calls/${legs[name].call}.json`, { Status: 'completed' }); note(`${name} hangs up`) }

async function merged() {
  await join('stranger', `app:${app}`); await join('person', `app:${app}`)
  await hold('stranger', true)
  const from = Date.now(), watching = watch(from)
  await join('line', `app:${lineApp}`); await watching
  // "... If the caller is still on your other line, press merge calls now." ends about 7.5 s after the answer.
  await wait(7500); await hold('stranger', false)
  await wait(1000); let n = events.length
  await say('stranger', 'stranger-hello')
  await agent(0, (e) => ['greeting', 'refusal'].includes(e.kind)); await wait(11000)
  n = events.length
  if (kind === 'scam') {
    await say('stranger', 'stranger-code'); await wait(1500); await say('person', 'person-code')
    await agent(n, (e) => e.kind === 'warning', 9000).catch(() => note('NO WARNING')); await wait(9000)
    await hangUp('stranger'); await wait(1500); n = events.length
    await say('person', 'person-gone'); await agent(n, (e) => e.kind === 'hint', 8000).catch(() => note('NO HINT')); await wait(4500)
    n = events.length
    await key(() => heardFrom(n, (e) => e.type === 'agent')); await wait(20000)
  } else {
    await say('stranger', 'stranger-package'); await wait(1000); await say('person', 'person-gate'); await wait(1000)
    await say('stranger', 'stranger-thanks'); await wait(9000)
  }
}
// Key 1 on the person's phone: first as the tone of that leg, through the bridge. If the bridge swallows it, on the leg to our line.
async function key(done) {
  await api('POST', `/Calls/${legs.person.end}.json`, { Twiml: '<Response><Play digits="1"/><Pause length="170"/></Response>' }); note('person presses 1 (through the bridge)')
  if (await until('an answer to the key', done, 6000).catch(() => null)) return
  await api('POST', `/Calls/${legs.line.call}.json`, { Twiml: `<Response><Play digits="1"/><Dial><Conference beep="false" endConferenceOnExit="false">${room}</Conference></Dial></Response>` }); note('person presses 1 (on the leg to our line)')
  await until('an answer to the key', done, 6000).catch(() => note('KEY 1 DID NOTHING'))
}
async function alone() {
  const from = Date.now()
  const c = await api('POST', '/Calls.json', { From: OUR, To: `app:${lineApp}`, ...RECORD, Twiml: `<Response><Pause length="3"/><Play digits="1"/><Pause length="8"/><Play>${base}/t26/person-alone.wav</Play><Pause length="22"/></Response>` })
  legs.line = { call: c.sid }; note('person dials; presses 1 after 3 s, speaks 8 s later', { sid: c.sid })
  await watch(from); await until('the end', async () => ['completed', 'failed', 'busy', 'no-answer'].includes((await api('GET', `/Calls/${c.sid}.json`)).status), 60000)
}

let failed = null
try { await (kind === 'alone' ? alone() : merged()) } catch (e) { failed = String(e.message ?? e); note('FAILED', { failed }) }
finally {
  for (const { call } of Object.values(legs)) if (call) await api('POST', `/Calls/${call}.json`, { Status: 'completed' }).catch(() => {})
  live?.close()
  writeFileSync(`${outDir}/${kind}.json`, JSON.stringify({ kind, room, startedAt: new Date(t0).toISOString(), failed, legs, log }, null, 1))
}
await wait(6000)
for (const [name, { call }] of Object.entries(legs)) for (const r of (await api('GET', `/Calls/${call}/Recordings.json`)).recordings) {
  await until('the recording', async () => (await api('GET', `/Recordings/${r.sid}.json`)).status === 'completed', 40000)
  const wav = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${creds.account_sid}/Recordings/${r.sid}.wav?RequestedChannels=2`, { headers: { Authorization: `Basic ${btoa(`${creds.account_sid}:${creds.auth_token}`)}` } })
  writeFileSync(`${outDir}/${kind}-${name}.wav`, Buffer.from(await wav.arrayBuffer())); console.log('recording', name, r.sid, `${r.duration} s`, r.start_time)
}
process.exit(failed ? 1 : 0)

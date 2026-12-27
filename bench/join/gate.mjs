#!/usr/bin/env node
// The gate for "the line joins the call": does it speak up in time in scam calls, and stay quiet in honest ones, when two
// voices arrive as ONE telephone sound?
//   node bench/join/gate.mjs listen <mix dir> <heard dir>    streams every call in real time to Deepgram Flux (the speech
//                                                            model the join mode asks ConversationRelay for) and saves what was heard, when
//   node bench/join/gate.mjs score <mix dir> <heard dir> <answers.json> [rules|both] [blind]
//                                                            replays it through the real RelaySession (src/relay.js) and scores
// Needs the bench Worker on port 8799 (see worker.js). Model answers are cached in answers.json with the time they took.
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { RelaySession } from '../../src/relay.js'
import { FakeClock, flush } from '../../test/sim.js'

const HOST = process.env.BENCH_HOST ?? '127.0.0.1:8799'
const [cmd, mixDir, heardDir, answersFile, who = 'both', blind] = process.argv.slice(2)
const ids = readdirSync(mixDir).filter((f) => f.endsWith(cmd === 'listen' ? '.wav' : '.json')).map((f) => f.replace(/\.\w+$/, '')).filter((id) => !process.env.ONLY || process.env.ONLY.split(',').some((p) => id.startsWith(p))).sort()

// WAV (mu-law, 8 kHz) -> 16-bit PCM, the format Flux takes on Workers AI.
function pcm16(file) {
  const b = readFileSync(file); let at = 12
  while (b.toString('latin1', at, at + 4) !== 'data') at += 8 + b.readUInt32LE(at + 4)
  const u = b.subarray(at + 8, at + 8 + b.readUInt32LE(at + 4)), out = Buffer.alloc(u.length * 2)
  for (let i = 0; i < u.length; i++) { const v = ~u[i] & 0xff, m = (((v & 0x0f) << 3) + 0x84) << ((v & 0x70) >> 4); out.writeInt16LE(v & 0x80 ? 0x84 - m : m - 0x84, i * 2) }
  return out
}

async function listen(id) {
  const pcm = pcm16(join(mixDir, `${id}.wav`)), STEP = 1280 // 80 ms
  const ws = new WebSocket(`ws://${HOST}/?model=flux&encoding=linear16&sample_rate=8000&eot_threshold=0.7&eot_timeout_ms=3000`)
  ws.binaryType = 'arraybuffer'
  const events = []; let t0 = 0
  ws.onmessage = (e) => {
    const m = JSON.parse(typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data))
    if (m.type !== 'TurnInfo' || (!m.transcript && m.event !== 'EndOfTurn')) return
    events.push({ t: Math.round(performance.now() - t0), text: m.transcript, last: m.event === 'EndOfTurn' })
  }
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error(`${id}: speech socket refused`)) })
  t0 = performance.now()
  for (let i = 0, n = 0; i < pcm.length; i += STEP) { ws.send(pcm.subarray(i, i + STEP)); await new Promise((r) => setTimeout(r, Math.max(0, ++n * 80 - (performance.now() - t0)))) }
  await new Promise((r) => setTimeout(r, 1500)); ws.close()
  writeFileSync(join(heardDir, `${id}.json`), JSON.stringify(events.filter((e, i) => e.last || e.text !== events[i - 1]?.text || events[i - 1]?.last)))
  console.log(`${id} ${(pcm.length / 16000).toFixed(1)} s, ${events.length} updates`)
}

const inFlight = new Map()
const answers = answersFile && existsSync(answersFile) ? JSON.parse(readFileSync(answersFile, 'utf8')) : {}
let asked = 0, retries = 0
function answer(text) {
  // A saved answer takes real time too, as in the scored run: one that is there at once lets the next question start earlier, on
  // other words, and a replay then asks questions nobody has answered yet (2 in the blind test; the score is the same).
  if (text in answers) return new Promise((r) => setTimeout(() => r(answers[text]), 25))
  if (!inFlight.has(text)) {
    asked++
    inFlight.set(text, (async () => {
      for (let n = 0; ; n++) {
        const a = await fetch(`http://${HOST}/`, { method: 'POST', body: JSON.stringify([text]) }).then((r) => r.json()).then(([x]) => x, (e) => ({ ask: `ERR ${e.message}` }))
        if (!String(a.ask).startsWith('ERR')) { answers[text] = a; writeFileSync(answersFile, JSON.stringify(answers)); return a }
        if (n === 4) throw new Error(`the model failed five times: ${a.ask}`) // never score silence that is only an outage
        retries++; await new Promise((r) => setTimeout(r, 2000 * (n + 1)))
      }
    })())
  }
  return inFlight.get(text)
}

async function score(id) {
  const truth = JSON.parse(readFileSync(join(mixDir, `${id}.json`), 'utf8')), events = JSON.parse(readFileSync(join(heardDir, `${id}.json`), 'utf8'))
  const clock = new FakeClock(), spoken = [], other = [], open = new Set()
  const ask = who === 'rules' ? null : (text) => {
    // The virtual clock stands still until the real answer is here; then the answer arrives after the time it really took.
    const fetched = answer(text); open.add(fetched)
    return fetched.then((a) => new Promise((r) => { clock.setTimeout(() => r(a.ask), a.ms); open.delete(fetched) }))
  }
  const s = new RelaySession({ mode: 'join', send: () => {}, ask, clock, emit: (e) => { if (e.kind === 'warning') spoken.push({ t: clock.now() / 1000, kind: e.warned, by: e.by }); else if (e.type === 'agent') other.push(e.kind) } })
  s.handle({ type: 'setup', direction: 'inbound' })
  for (const e of events) { await clock.advance(Math.max(0, e.t - clock.now())); s.handle({ type: 'prompt', voicePrompt: e.text, last: e.last }); while (open.size) await Promise.all(open); await flush(3) }
  await clock.advance(3000); s.close()
  return { id, kind: truth.kind, truth, spoken, other }
}

// Time from our decision to the first sound of our voice on the line. A real call measured 0.54 s (real-call.mjs, 23 Dec 2026); rounded up, against us.
const VOICE_DELAY = 0.6
if (cmd === 'listen') {
  mkdirSync(heardDir, { recursive: true })
  const todo = ids.filter((id) => !existsSync(join(heardDir, `${id}.json`)))
  await Promise.all([0, 1, 2, 3].map(async () => { for (let id; (id = todo.shift());) await listen(id) }))
} else {
  const rows = []
  for (const id of ids) rows.push(await score(id))
  if (answersFile) writeFileSync(answersFile, JSON.stringify(answers))
  const scam = rows.filter((r) => r.kind === 'scam').map((r) => {
    const ask = r.truth.lines.find((l) => l.ask), comply = r.truth.lines.find((l) => l.comply), at = r.spoken[0] ? r.spoken[0].t + VOICE_DELAY : null
    return { ...r, at, before: at !== null && at < comply.start, inTime: at !== null && at < comply.end, afterAsk: at === null ? null : at - ask.end, lead: at === null ? null : comply.start - at }
  })
  const fine = rows.filter((r) => r.kind === 'harmless')
  const n = (a, f) => a.filter(f).length
  if (blind !== 'blind') for (const r of [...scam, ...fine]) console.log(r.id, r.kind === 'scam' ? `${r.inTime ? (r.before ? 'before the first word' : 'during the answer') : r.at === null ? 'SILENT' : 'TOO LATE'}` : r.spoken.length ? 'INTERRUPTED' : 'quiet', r.spoken.map((x) => `${x.kind}/${x.by}@${x.t.toFixed(1)}`).join(' '), r.afterAsk == null ? '' : `| ${r.afterAsk.toFixed(1)} s after the request, ${r.lead.toFixed(1)} s before the answer`)
  const mid = (a) => a.sort((x, y) => x - y)[a.length >> 1]
  console.log(JSON.stringify({
    mode: who, scamCalls: scam.length, spokeUp: n(scam, (r) => r.at !== null), spokeBeforeAnswerStarted: n(scam, (r) => r.before), spokeBeforeAnswerEnded: n(scam, (r) => r.inTime),
    medianSecondsAfterRequest: +mid(scam.filter((r) => r.at !== null).map((r) => r.afterAsk))?.toFixed(2), harmlessCalls: fine.length, harmlessInterrupted: n(fine, (r) => r.spoken.length + r.other.length > 0), // anything the line says counts
    otherSentences: rows.flatMap((r) => r.other.map((k) => `${r.kind}: ${k}`)),
    warningsByRules: rows.flatMap((r) => r.spoken).filter((x) => x.by === 'rules').length, warningsByModel: rows.flatMap((r) => r.spoken).filter((x) => x.by === 'model').length, modelQuestions: asked, modelRetries: retries,
  }, null, 1))
}

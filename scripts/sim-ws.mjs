#!/usr/bin/env node
// Plays Twilio's side of a call against a running Worker (wrangler dev or deployed), over real HTTP + WebSocket:
// signed voice webhook -> TwiML -> signed WebSocket -> setup -> caller prompts (and one barge-in) -> agent replies.
// The caller is a page visitor who calls alone: a caller with a phone number first has to press 1.
// Usage: SIM_AUTH_TOKEN=<token> node scripts/sim-ws.mjs [baseUrl] [scenario|all]
import { readFileSync } from 'node:fs'
import { signatureFor } from '../src/twilio.js'

const SCENARIOS = {
  bank: ['Hi. Someone from my bank just called and asked me to read them the code they texted me.', "No, that's all, thank you."],
  grandparent: [
    'My grandson called me crying. He was in a car accident and needs money for a lawyer.',
    'Yes, he said not to tell his parents.',
    'He wants me to buy gift cards and read him the numbers.',
    { bargeInBefore: true, then: 'But he sounded exactly like him.' },
    'No thanks, bye.',
  ],
  paraphrase: ['A man from the fraud team wanted me to tell him the message my phone just got.', 'Where do I report this?', 'No, that is all. Bye.'],
  government: ['I just got a strange phone call and I feel uneasy.', 'They said they were from the government.', 'They said I would be arrested today unless I paid.', 'Okay. Bye.'],
  delivery: ['UPS called about a package I ordered last week.', 'No, they just confirmed the delivery time.', "That's all, bye."],
}

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
const pick = process.argv[3] ?? 'all'
const token = process.env.SIM_AUTH_TOKEN ?? /TWILIO_AUTH_TOKEN=(.*)/.exec(readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8'))?.[1]

async function runCall(name, lines) {
  const callSid = `CA${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')}`
  const params = { AccountSid: 'ACsimulator', CallSid: callSid, From: `client:sim-${callSid.slice(-8)}`, To: '+15555550199', Direction: 'inbound', CallStatus: 'ringing' }
  const voiceUrl = `${base}/twilio/voice`
  const res = await fetch(voiceUrl, { method: 'POST', body: new URLSearchParams(params), headers: { 'X-Twilio-Signature': await signatureFor(token, voiceUrl, params) } })
  const twiml = await res.text()
  const wssUrl = /<ConversationRelay url="([^"]+)"/.exec(twiml)?.[1]?.replace(/&amp;/g, '&')
  if (!wssUrl) throw new Error(`no ConversationRelay in TwiML (${res.status}): ${twiml.slice(0, 200)}`)
  const greeting = /welcomeGreeting="([^"]+)"/.exec(twiml)?.[1]
  console.log(`\n=== ${name} ===\nTwiML ok (${res.status}); greeting: ${greeting}`)

  const connectUrl = base.startsWith('http://') ? wssUrl.replace(/^wss:/, 'ws:') : wssUrl
  const ws = new WebSocket(connectUrl, { headers: { 'X-Twilio-Signature': await signatureFor(token, wssUrl, {}) } })
  const inbox = []
  let wake = () => {}
  ws.onmessage = (e) => { inbox.push({ at: performance.now(), msg: JSON.parse(e.data) }); wake() }
  ws.onclose = (e) => { inbox.push({ at: performance.now(), msg: { type: '__closed', code: e.code } }); wake() }
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('websocket refused')) })
  const send = (m) => ws.send(JSON.stringify(m))
  // The live view the browser page uses: prints what the agent heard and which signs (AI = from the model).
  const watcher = new WebSocket(`${connectUrl.replace(/\/relay.*$/, '')}/live?call=${callSid}`)
  watcher.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.type === 'caller') console.log(`  heard: ${m.text} | signs: ${m.signals.join(', ')} | AI added: ${m.fromModel.join(', ') || '-'}`)
    if (m.type === 'agent' && typeof m.replyMs === 'number') answers.push(m.replyMs)
  }
  const next = async (ms = 15000) => {
    const deadline = performance.now() + ms
    while (!inbox.length) {
      if (performance.now() > deadline) throw new Error('timeout waiting for the agent')
      await new Promise((r) => { wake = r; setTimeout(r, 50) })
    }
    return inbox.shift()
  }
  send({ type: 'setup', sessionId: 'VXsim', accountSid: params.AccountSid, callSid: params.CallSid, from: params.From, to: params.To, direction: 'inbound', callStatus: 'RINGING', customParameters: {} })

  const turns = []
  for (const line of lines) {
    const text = typeof line === 'string' ? line : line.then
    const t0 = performance.now()
    send({ type: 'prompt', voicePrompt: text, lang: 'en-US', last: true })
    console.log(`CALLER: ${text}`)
    let reply = '', first = null
    for (;;) {
      const { at, msg } = await next()
      if (msg.type === '__closed') throw new Error(`socket closed ${msg.code}`)
      if (msg.type === 'end') { console.log(`  (end: ${msg.handoffData})`); break }
      if (msg.type !== 'text') continue
      if (first === null && msg.token) first = at - t0
      reply += msg.token
      if (msg.last) break
    }
    turns.push({ caller: text, firstTokenMs: Math.round(first ?? -1), agent: reply.trim() })
    console.log(`  AGENT (${Math.round(first ?? -1)} ms to first words): ${reply.trim()}`)
    const nextLine = lines[lines.indexOf(line) + 1]
    if (nextLine && typeof nextLine !== 'string' && nextLine.bargeInBefore) {
      const heard = reply.split(/(?<=[.!?])\s/)[0]
      send({ type: 'interrupt', utteranceUntilInterrupt: heard, durationUntilInterruptMs: 1800 })
      console.log(`  (caller barges in after hearing: "${heard}")`)
    }
  }
  // The end message follows once the goodbye has had time to be spoken.
  const end = (await next(25000)).msg
  if (end.type !== 'end') throw new Error(`expected end, got ${end.type}`)
  console.log(`  (end: ${end.handoffData})`)
  ws.close(1000, 'sim done')
  watcher.close()
  return turns
}

const answers = [] // server time from the caller's words to the first words of the answer (after any filler)
const results = {}
for (const [name, lines] of Object.entries(SCENARIOS)) if (pick === 'all' || pick === name) results[name] = await runCall(name, lines)
const firsts = Object.values(results).flat().map((t) => t.firstTokenMs).filter((x) => x >= 0).sort((a, b) => a - b)
answers.sort((a, b) => a - b)
console.log(`\nSUMMARY ${JSON.stringify({ base, calls: Object.keys(results).length, turns: firsts.length, firstWordsMs: { median: firsts[firsts.length >> 1], max: firsts.at(-1) }, answerMs: { n: answers.length, median: answers[answers.length >> 1], p90: answers[Math.floor(answers.length * 0.9)], max: answers.at(-1) } })}`)

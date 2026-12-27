#!/usr/bin/env node
// Plays one mixed recording into a REAL call: page -> Twilio Voice SDK -> ConversationRelay -> this Worker, in join mode.
// Records what the line heard and said, and when, plus the sound of our voice. Costs about 0.08 USD a minute.
//   node bench/join/real-call.mjs <pageUrl> <outDir> <call.wav> [<call.wav> ...]     (starts its own muted, headless Chrome)
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const [pageUrl, outDir, ...files] = process.argv.slice(2)
mkdirSync(outDir, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'so-real-'))
const chrome = spawn(process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const wsUrl = await new Promise((r) => { let b = ''; chrome.stderr.on('data', (d) => { b += d; const m = /ws:\/\/\S+/.exec(b); if (m) r(m[0]) }) })
process.on('exit', () => { chrome.kill('SIGKILL'); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) }) // an error must not leave an open call behind, nor 70 MB of profile
const ws = new WebSocket(wsUrl); await new Promise((r) => { ws.onopen = r })
let id = 0; const pending = new Map()
ws.onmessage = (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d); pending.delete(d.id) }
const send = (method, params = {}, sessionId) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params, sessionId })) })
const { result: { targetId } } = await send('Target.createTarget', { url: pageUrl })
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true })
const run = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId)
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500))
  return r.result?.result?.value
}
await new Promise((r) => setTimeout(r, 3500))
for (const file of files) {
  const out = await run(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const ctx = new AudioContext({ sampleRate: 48000 }), line = ctx.createMediaStreamDestination(), both = ctx.createMediaStreamDestination()
    const buf = await ctx.decodeAudioData(Uint8Array.from(atob(${JSON.stringify(readFileSync(file).toString('base64'))}), (c) => c.charCodeAt(0)).buffer)
    const r = await fetch('/token', { method: 'POST' }); if (!r.ok) throw new Error('token ' + r.status + ' ' + await r.text())
    const device = new Twilio.Device((await r.json()).token, { codecPreferences: ['pcmu'], logLevel: 'error', getUserMedia: async () => line.stream })
    const errors = []; device.on('error', (e) => errors.push(String(e)))
    const c = await device.connect({ params: { mode: 'join' } })
    c.on('error', (e) => errors.push(String(e)))
    await new Promise((ok, no) => { c.on('accept', ok); setTimeout(() => no(new Error('no answer ' + errors)), 15000) })
    const wall0 = Date.now(), at = () => Date.now() - wall0, events = [], voice = []
    const live = new WebSocket(location.origin.replace('http', 'ws') + '/live?call=' + c.parameters.CallSid)
    live.onmessage = (m) => events.push({ ...JSON.parse(m.data), t: at() })
    for (let i = 0; i < 100 && !c.getRemoteStream(); i++) await wait(50)
    const an = ctx.createAnalyser(); an.fftSize = 1024; const remote = ctx.createMediaStreamSource(c.getRemoteStream()); remote.connect(an); remote.connect(both)
    const rec = new MediaRecorder(both.stream, { mimeType: 'audio/webm;codecs=opus' }), chunks = []; rec.ondataavailable = (e) => chunks.push(e.data); rec.start()
    let loud = 0, on = false; const a = new Float32Array(1024)
    const iv = setInterval(() => { an.getFloatTimeDomainData(a); const v = Math.sqrt(a.reduce((x, y) => x + y * y, 0) / 1024); if (v > 0.008) { loud = at(); if (!on) { on = true; voice.push([at(), null]) } } else if (on && at() - loud > 700) { on = false; voice.at(-1)[1] = loud } }, 20)
    for (let i = 0; i < 400 && !(voice.length && voice.at(-1)[1] && at() - voice.at(-1)[1] > 900); i++) await wait(50)   // the greeting is over
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(line); src.connect(both); const playAt = at(); src.start()
    await new Promise((r) => { src.onended = r }); await wait(9000)
    clearInterval(iv); rec.stop(); await new Promise((r) => { rec.onstop = r })
    const u = new Uint8Array(await new Blob(chunks).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768))
    const status = c.status(); c.disconnect(); live.close(); await wait(500); device.destroy(); await ctx.close()
    return { playAt, voice, events, errors, status, audio: btoa(s) }
  })()`)
  const name = basename(file, '.wav')
  writeFileSync(join(outDir, `${name}.webm`), Buffer.from(out.audio, 'base64')); delete out.audio
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify(out, null, 1))
  console.log(name, `status ${out.status}`, out.errors.join('; ') || 'no errors', `our voice ${JSON.stringify(out.voice.map((v) => v.map((x) => x && +((x - out.playAt) / 1000).toFixed(2))))}`)
  for (const e of out.events) console.log(`  ${((e.t - out.playAt) / 1000).toFixed(2)} s ${e.type}${e.kind ? `/${e.kind}` : ''}: ${e.text ?? ''}${e.warned ? ` [${e.warned} by ${e.by}]` : ''}`)
}
await send('Target.closeTarget', { targetId }); ws.close(); chrome.kill()

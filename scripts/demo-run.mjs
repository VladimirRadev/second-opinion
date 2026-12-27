#!/usr/bin/env node
// Presses through "Let our scammer call you" (or the honest caller) in its own muted, headless Chrome against a REAL line,
// and saves what a visitor sees and hears: screen frames, the page's sounds and the helper's voice on separate tracks, the texts.
//   node scripts/demo-run.mjs <pageUrl> <outDir> [scam|honest] [readout]      WIDTH, HEIGHT, SCALE set the picture
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [pageUrl, outDir, kind = 'scam', readout] = process.argv.slice(2)
const W = Number(process.env.WIDTH ?? 1440), H = Number(process.env.HEIGHT ?? 900), S = Number(process.env.SCALE ?? 1)
mkdirSync(join(outDir, 'frames'), { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'so-demo-'))
const chrome = spawn(process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--mute-audio', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
process.on('exit', () => { chrome.kill('SIGKILL'); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) }) // a profile is about 70 MB
const wsUrl = await new Promise((r) => { let b = ''; chrome.stderr.on('data', (d) => { b += d; const m = /ws:\/\/\S+/.exec(b); if (m) r(m[0]) }) })
const ws = new WebSocket(wsUrl); await new Promise((r) => { ws.onopen = r })
let id = 0, sessionId, t0 = 0; const pending = new Map(), times = []
const send = (method, params = {}, session = sessionId) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params, sessionId: session })) })
ws.onmessage = (m) => {
  const d = JSON.parse(m.data); pending.get(d.id)?.(d); pending.delete(d.id)
  if (d.method === 'Page.screencastFrame') { times.push(Math.round(d.params.metadata.timestamp * 1000)); writeFileSync(join(outDir, 'frames', `${String(times.length).padStart(5, '0')}.jpg`), Buffer.from(d.params.data, 'base64')); send('Page.screencastFrameAck', { sessionId: d.params.sessionId }) }
  if (d.method === 'Runtime.exceptionThrown') console.log('PAGE ERROR', d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text)
}
const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' }, undefined)
sessionId = (await send('Target.attachToTarget', { targetId, flatten: true }, undefined)).result.sessionId
const run = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500)); return r.result?.result?.value }
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: S, mobile: false })
// Taps both sounds before they reach the (muted) speakers: what the page plays, and the helper's voice from the call.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const tap = (ctx) => (ctx.__tap ??= (() => { const d = ctx.createMediaStreamDestination(); record(d.stream, 'page'); return d })())
  window.__rec = {}; window.__log = []
  function record(stream, name) { if (window.__rec[name]) return; const r = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 }), e = { r, chunks: [], at: Date.now() }; r.ondataavailable = (x) => e.chunks.push(x.data); r.start(500); window.__rec[name] = e }
  const connect = AudioNode.prototype.connect
  AudioNode.prototype.connect = function (to, ...a) { if (to === this.context.destination) connect.call(this, tap(this.context)); return connect.call(this, to, ...a) }
  const so = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject')
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { ...so, set(v) { so.set.call(this, v); if (v && v.getAudioTracks?.().length) record(v, 'helper') } })
  addEventListener('DOMContentLoaded', () => { const see = () => { const t = document.getElementById('handset').dataset.state + ' | ' + document.getElementById('who-name').textContent + ' | ' + document.getElementById('caption').innerText; if (window.__log.at(-1)?.t !== t) window.__log.push({ at: Date.now(), t }) }; new MutationObserver(see).observe(document.getElementById('handset'), { subtree: true, childList: true, attributes: true, characterData: true }) })
})()` })
await send('Page.navigate', { url: pageUrl }); await new Promise((r) => setTimeout(r, 2500))
await send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W * S, maxHeight: H * S }); t0 = Date.now()
const click = async (button, max, pause = 700) => { for (let i = 0; i < max * 10; i++) { if (await run(`!document.getElementById('${button}').hidden`)) { await new Promise((r) => setTimeout(r, pause)); await run(`document.getElementById('${button}').click()`); return true } await new Promise((r) => setTimeout(r, 100)) } return false }
const clicks = {}
await click(kind === 'honest' ? 'honest' : 'demo', 5); for (const [b, pause] of [['answer', 1800], ['add', 7800], ['merge', 2200]]) { await click(b, 20, pause); clicks[b] = Date.now() - t0 }
if (readout) { await click('readout', 40, 250); clicks.readout = Date.now() - t0 }
for (let i = 0; i < 700 && !(await run(`!document.getElementById('demo').hidden`)); i++) await new Promise((r) => setTimeout(r, 100))
await new Promise((r) => setTimeout(r, 2000)); await send('Page.stopScreencast')
const out = await run(`(async () => { const o = {}; for (const [n, e] of Object.entries(window.__rec)) { if (e.r.state !== 'inactive') { const s = new Promise((r) => { e.r.onstop = r }); e.r.stop(); await s } const u = new Uint8Array(await new Blob(e.chunks).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); o[n] = { at: e.at, b64: btoa(s) } } return { sound: o, log: window.__log, heard: [...document.querySelectorAll('#heard-log li')].map((li) => li.innerText.replace(/\\s+/g, ' ')), end: document.getElementById('who-name').textContent, note: document.getElementById('demo-note').innerText } })()`)
const sound = {}
for (const [n, e] of Object.entries(out.sound)) { writeFileSync(join(outDir, `${n}.webm`), Buffer.from(e.b64, 'base64')); sound[n] = e.at - t0 }
writeFileSync(join(outDir, 'run.json'), JSON.stringify({ pageUrl, kind, clicks, sound, frames: times.map((t) => t - t0), log: out.log.map((l) => ({ at: l.at - t0, t: l.t })), heard: out.heard, end: out.end, note: out.note }, null, 1))
console.log(JSON.stringify({ end: out.end, note: out.note, clicks, sound, frames: times.length }, null, 1)); for (const l of out.log) console.log(((l.at - t0) / 1000).toFixed(1), l.t); console.log(out.heard.join('\n'))
process.exit(0)

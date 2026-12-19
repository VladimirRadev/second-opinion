#!/usr/bin/env node
// Places a REAL call from the browser page (Twilio Voice JS SDK -> ConversationRelay -> this Worker) with recorded
// caller lines instead of a microphone, waits for the agent to finish speaking before each line, and records both
// sides of the call plus screen frames. Used for end-to-end checks and for the demo video.
//
// Start a headless Chrome first (no window, no speakers, no microphone):
//   chrome --headless=new --remote-debugging-port=9445 --user-data-dir=/tmp/so-chrome --autoplay-policy=no-user-gesture-required --window-size=1440,900
// Usage: node scripts/browser-call.mjs <pageUrl> <outDir> <line.wav> [<line.wav> ...]
//   A file name starting with "barge-" is played 2.5 s after the agent STARTS speaking (a barge-in), not after it stops.
//   QUIET_MS (default 1300): silence that counts as "the agent finished"; raise it when a filler and the question that
//   follows it are more than 1.3 s apart, or the next line talks over the question.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'

const [pageUrl, outDir, ...lines] = process.argv.slice(2)
if (!pageUrl || !outDir || !lines.length) { console.error('usage: browser-call.mjs <pageUrl> <outDir> <line.wav>...'); process.exit(2) }
const PORT = process.env.CDP_PORT ?? '9445'
mkdirSync(join(outDir, 'frames'), { recursive: true })

const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()
const ws = new WebSocket(webSocketDebuggerUrl)
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
let id = 0
const pending = new Map(), handlers = []
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } else for (const h of handlers) h(d) }
const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params, sessionId })) })

const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank', background: true })
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true })
const s = (method, params) => send(method, params, sessionId)
const ev = async (expression) => {
  const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400))
  return r.result?.result?.value
}
await s('Page.enable')
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await s('Page.navigate', { url: pageUrl })
await new Promise((r) => setTimeout(r, 3000))

// Screen frames with their capture time, for the video.
let frames = 0
const t0 = Date.now()
const frameTimes = []
handlers.push((d) => {
  if (d.method !== 'Page.screencastFrame' || d.sessionId !== sessionId) return
  frames += 1
  writeFileSync(join(outDir, 'frames', `${String(frames).padStart(5, '0')}.jpg`), Buffer.from(d.params.data, 'base64'))
  frameTimes.push(Date.now() - t0)
  s('Page.screencastFrameAck', { sessionId: d.params.sessionId })
})
await s('Page.startScreencast', { format: 'jpeg', quality: 85, maxWidth: 1440, maxHeight: 900, everyNthFrame: Number(process.env.NTH_FRAME ?? 2) })

// The fake microphone: caller lines go into a MediaStream; the recorder hears the caller and the agent.
const wavs = lines.map((f) => ({ name: basename(f), b64: readFileSync(f).toString('base64') }))
await ev(`(async () => {
  const ctx = new AudioContext({ sampleRate: 48000 })
  const mic = ctx.createMediaStreamDestination(), mix = ctx.createMediaStreamDestination()
  const callerGain = ctx.createGain(); callerGain.connect(mic); callerGain.connect(mix)
  const buffers = []
  for (const w of ${JSON.stringify(wavs)}) buffers.push({ name: w.name, buf: await ctx.decodeAudioData(Uint8Array.from(atob(w.b64), (c) => c.charCodeAt(0)).buffer) })
  navigator.mediaDevices.getUserMedia = async () => mic.stream
  window.__h = { ctx, mix, callerGain, buffers, analyser: null, chunks: [], rec: null, t0: performance.now(), marks: [] }
  return buffers.length
})()`)

await ev(`document.getElementById('dial').click(), 'dialled'`)
for (let i = 0; i < 40 && !(await ev(`!!(typeof call !== 'undefined' && call && call.status && call.status() === 'open')`)); i++) await new Promise((r) => setTimeout(r, 500))
await ev(`(() => {
  const h = window.__h
  const remote = h.ctx.createMediaStreamSource(call.getRemoteStream())
  h.analyser = h.ctx.createAnalyser(); h.analyser.fftSize = 2048
  remote.connect(h.analyser); remote.connect(h.mix)
  h.rec = new MediaRecorder(h.mix.stream, { mimeType: 'audio/webm;codecs=opus' })
  h.rec.ondataavailable = (e) => h.chunks.push(e.data)
  h.rec.start(1000); h.recStart = performance.now(); h.recStartWall = Date.now()
  h.level = () => { const a = new Float32Array(h.analyser.fftSize); h.analyser.getFloatTimeDomainData(a); return Math.sqrt(a.reduce((x, v) => x + v * v, 0) / a.length) }
  return 'recording'
})()`)

// Waits for the agent: started speaking (level above threshold), then quiet for quietMs, at least minMs after it first spoke
// (the greeting, plus Twilio's trial notice on a trial account, has pauses longer than quietMs).
const waitAgent = (mode, quietMs = 1300, maxMs = 60000, minMs = 0) => ev(`new Promise((resolve) => {
  const h = window.__h, start = performance.now(); let spoke = false, spokeAt = 0, quietSince = 0
  const iv = setInterval(() => {
    const now = performance.now(), lvl = h.level()
    if (lvl > 0.01) { if (!spoke) spokeAt = now; spoke = true; quietSince = 0 } else if (spoke && !quietSince) quietSince = now
    const done = ${JSON.stringify(mode)} === 'started' ? spoke && now - spokeAt > 2500 : spoke && quietSince && now - quietSince > ${quietMs} && now - spokeAt > ${minMs}
    if (done || now - start > ${maxMs}) { clearInterval(iv); resolve({ at: Math.round(now - h.recStart), firstSoundMs: spoke ? Math.round(spokeAt - start) : null }) }
  }, 50)
})`)
const play = (i) => ev(`new Promise((resolve) => {
  const h = window.__h, b = h.buffers[${i}], src = h.ctx.createBufferSource()
  src.buffer = b.buf; src.connect(h.callerGain); h.marks.push({ line: b.name, startMs: Math.round(performance.now() - h.recStart), durMs: Math.round(b.buf.duration * 1000) })
  src.onended = () => resolve(b.name); src.start()
})`)

// voiceToVoiceMs: from the end of a caller line to the first sound of the agent's answer, as heard in the browser
// (Twilio speech recognition, turn detection, this Worker, the model and text-to-speech together).
const timeline = []
for (let i = 0; i <= wavs.length; i++) {
  const w = await (i === wavs.length ? waitAgent('stopped', 2500, 45000) : waitAgent(wavs[i]?.name.startsWith('barge-') ? 'started' : 'stopped', Number(process.env.QUIET_MS ?? 1300), 60000, i === 0 ? Number(process.env.FIRST_MIN_MS ?? 15000) : 0))
  if (i > 0 && !wavs[i - 1].name.startsWith('barge-') && !wavs[i]?.name.startsWith('barge-')) timeline.push({ afterLine: wavs[i - 1].name, voiceToVoiceMs: w.firstSoundMs })
  if (i === wavs.length) break
  console.log(`line ${i + 1} (${wavs[i].name}) at ${w.at} ms`)
  await play(i)
}
await new Promise((r) => setTimeout(r, 1500))
const b64 = await ev(`new Promise((resolve) => { const h = window.__h; h.rec.onstop = async () => { const b = new Blob(h.chunks, { type: 'audio/webm' }); const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); resolve(btoa(s)) }; h.rec.stop() })`)
writeFileSync(join(outDir, 'call.webm'), Buffer.from(b64, 'base64'))
const marks = await ev('window.__h.marks')
const recStartWall = await ev('window.__h.recStartWall')
const view = await ev(`({ status: document.getElementById('status').textContent, verdict: document.getElementById('verdict').textContent, latency: document.getElementById('latency').textContent, log: [...document.querySelectorAll('#log li')].map((li) => li.innerText.replace(/\\s+/g, ' ')) })`)
await s('Page.stopScreencast')
await ev(`(typeof call !== 'undefined' && call) ? (call.disconnect(), 'hung up') : 'ended'`)
writeFileSync(join(outDir, 'timeline.json'), JSON.stringify({ pageUrl, note: 'frame time on the recording = frameTimes[i] - recordingStartsAtFrameMs', recordingStartsAtFrameMs: recStartWall - t0, marks, timeline, frameTimes, view }, null, 2))
console.log(JSON.stringify({ frames, marks: marks.length, timeline, view }, null, 1))
await send('Target.closeTarget', { targetId })
ws.close()

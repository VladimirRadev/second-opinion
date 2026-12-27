// The demo on the page ("Let our scammer call you") in a stand-in browser, 40 times faster than real time: what does it claim when the line fails?
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const FASTER = 40, code = readFileSync(new URL('../public/demo.js', import.meta.url), 'utf8')
const SECONDS = { 'scam-1': 7, 'scam-2': 2, 'scam-3': 2, 'scam-4': 8.3, 'scam-5': 2.9, 'scam-6': 1, 'you-1': 2, 'you-2': 2, 'honest-1': 4, 'honest-2': 7, 'honest-3': 2, 'honest-4': 4 }

async function visit(kind, script) {
  const els = {}, el = (id) => (els[id] ??= node(id)), heard = [], fetched = []
  function node(id) {
    let clicks = []
    const n = { id, dataset: {}, hidden: ['answer', 'add', 'merge', 'readout', 'stop', 'sms', 'party', 'heard'].includes(id), textContent: '', className: '', kids: [], style: {},
      addEventListener: (k, f, o) => { if (k === 'click') clicks.push({ f, once: o?.once }) }, click() { const now = clicks; clicks = now.filter((x) => !x.once); now.forEach((x) => x.f()) },
      replaceChildren(...c) { n.kids = c; n.textContent = c.map((x) => x.textContent ?? '').join('') }, append(...c) { n.kids.push(...c) }, setAttribute() {}, scrollIntoView() {},
      get lastElementChild() { return n.kids.at(-1) }, get lastChild() { return n.kids.at(-1) ?? node('') }, get firstElementChild() { return (n.fc ??= node('')) }, get firstChild() { return n.kids[0] ?? (n.fch ??= node('')) } }
    return n
  }
  const now = () => performance.now() * FASTER, later = (f, ms = 0) => setTimeout(f, ms / FASTER), wait = (ms) => new Promise((r) => later(r, ms))
  const line = {}, sockets = [], buffers = new Map()
  class AudioContext {
    currentTime = 0; destination = {}
    async resume() {}
    createGain() { return { connect() {}, disconnect() {}, gain: { value: 0, setValueAtTime() {} } } }
    createMediaStreamDestination() { return { stream: {} } }
    createOscillator() { return { frequency: {}, connect() {}, start() {}, stop() {} } }
    async decodeAudioData(b) { return b }
    createBufferSource() { const s = { connect() {}, start() { later(() => s.onended?.(), s.buffer.duration * 1000) } }; return s }
  }
  const ctx = { console, URLSearchParams, Date, AudioContext, clearTimeout, clearInterval, performance: { now }, setTimeout: later, setInterval: (f, ms) => setInterval(f, ms / FASTER), location: { search: '', protocol: 'https:', host: 'x' },
    document: { getElementById: el, createElement: () => node(''), createTextNode: (textContent) => ({ textContent }) },
    fetch: async (u) => { fetched.push(u); const n = /demo\/(.+)\.mp3/.exec(u)?.[1]; if (n) return { ok: true, arrayBuffer: async () => ({ duration: SECONDS[n] ?? 6 }) }; return u === '/token' ? { ok: true, json: async () => ({ token: 'x' }) } : { ok: true, json: async () => ({ 'help-1': 'Hello.', 'help-2': 'Stop.', 'help-3': 'Stop.' }) } },
    WebSocket: class { constructor() { sockets.push(this) } close() {} },
    Twilio: { Device: class { async connect() { return { parameters: { CallSid: 'CA1' }, on: (k, f) => { (line[k] ??= []).push(f); if (k === 'accept') later(f, 300) }, disconnect() {} } } destroy() {} } } }
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(code, ctx)
  const until = async (f) => { for (let i = 0; i < 6000 && !f(); i++) await new Promise((r) => setTimeout(r, 1)); assert.ok(f(), `waited for ${f}`) }
  const voice = async (ms) => { const end = now() + ms; while (now() < end) { line.volume?.forEach((f) => f(0, 0.2)); await new Promise((r) => setTimeout(r, 1)) } }
  const live = (e) => sockets.forEach((s) => s.onmessage?.({ data: JSON.stringify(e) }))
  const say = (what) => { live({ type: 'agent', kind: what, text: `${what} text` }); return voice(4000) }
  const caption = (re) => until(() => re.test(el('caption').textContent))
  const press = async () => { el(kind === 'honest' ? 'honest' : 'demo').click(); for (const b of ['answer', 'add', 'merge']) { await until(() => !el(b).hidden); el(b).click() } }
  const end = async () => { await until(() => el('demo').hidden === false); return `${el('handset').dataset.state} | ${el('who-name').textContent} | ${el('caption').textContent}` }
  await press(); await until(() => sockets.at(-1)?.onmessage)
  await script({ voice, live, say, wait, caption, drop: () => (line.disconnect ?? []).forEach((f) => f()), end, press, el })
  return { end: await end(), note: el('demo-note').firstChild.textContent, fetched }
}

test('review 15: the page names a dropped line as dropped, in the honest and in the scam call', { concurrency: true }, async () => {
  const [honest, scam] = await Promise.all([
    visit('honest', async ({ say, drop, wait }) => { await say('greeting'); await wait(2000); drop() }),
    visit('scam', async ({ say, drop, caption }) => { await say('greeting'); await caption(/six digit code/); drop() }),
  ])
  for (const v of [honest, scam]) { assert.match(v.end, /^warned \| Our line dropped out of the call \|/); assert.doesNotMatch(v.end, /stayed quiet|did not speak up/) }
})

test('review 15: every warning counts: a warning only at the second request, and one that is only heard because the live view is blocked', async () => {
  const [second, blocked, both, none] = await Promise.all([
    visit('scam', async ({ say, caption }) => { await say('greeting'); await caption(/don't listen to that/); await say('warning') }),
    visit('scam', async ({ voice, caption }) => { await voice(6000); await caption(/six digit code/); await voice(5000); await caption(/don't listen to that/); await voice(5000) }),
    visit('scam', async ({ say, caption }) => { await say('greeting'); await caption(/six digit code/); await say('warning'); await caption(/don't listen to that/); await say('warning') }),
    visit('scam', async ({ say }) => { await say('greeting') }),
  ])
  assert.match(second.end, /^won \| Our scammer hung up first \| It missed the first request and spoke up at the second\./)
  assert.match(blocked.end, /^won \| Our scammer hung up first/); assert.match(both.end, /^won \| Our scammer hung up first \| Our scammer follows a script/)
  assert.match(none.end, /^warned \| It did not speak up/)
})

test('after a refusal the page plays the recorded run only when the button is pressed again, and calls it recorded', async () => {
  let first; const v = await visit('scam', async ({ say, end, press, el }) => { await say('refusal'); first = await end(); assert.doesNotMatch(el('demo-note').firstChild.textContent, /recorded/); await press() })
  assert.match(first, /^warned \| It could not check this call \| .*Press the button to hear a recorded run/)
  assert.match(v.note, /you hear a recorded run/); assert.match(v.end, /^won \|/)
})

// ConversationRelay simulator for tests: plays Twilio's side of the WebSocket in process,
// with a fake clock, and checks every outgoing message against the documented schema.
import { RelaySession } from '../src/relay.js'

export class FakeClock {
  constructor() { this.t = 0; this.timers = new Map(); this.seq = 0 }
  now() { return this.t }
  setTimeout(fn, ms) { const id = ++this.seq; this.timers.set(id, { at: this.t + ms, fn }); return id }
  clearTimeout(id) { this.timers.delete(id) }
  async advance(ms) {
    const end = this.t + ms
    for (;;) {
      const due = [...this.timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      this.timers.delete(due[0]); this.t = due[1].at; due[1].fn(); await flush()
    }
    this.t = end; await flush()
  }
}

export const flush = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

const ALLOWED = {
  text: new Set(['type', 'token', 'last', 'lang', 'interruptible', 'preemptible']),
  end: new Set(['type', 'handoffData']),
  config: new Set(['type', 'language', 'session']),
}

// Throws like Twilio would answer with error 64107 for unknown types or fields.
export function validateOutgoing(m) {
  const allowed = ALLOWED[m?.type]
  if (!allowed) throw new Error(`64107: unknown message type ${m?.type}`)
  for (const k of Object.keys(m)) if (!allowed.has(k)) throw new Error(`64107: unexpected field ${k} in ${m.type}`)
  if (m.type === 'text' && (typeof m.token !== 'string' || typeof m.last !== 'boolean')) throw new Error('64107: bad text message')
  if (m.type === 'end' && m.handoffData !== undefined && typeof m.handoffData !== 'string') throw new Error('64107: handoffData must be a string')
}

// Fake model: each call takes the next scripted reply and streams it word by word.
export function scriptedLLM(replies, { clock, msPerToken = 0, fail } = {}) {
  const calls = []
  const llm = async function* (messages, signal) {
    calls.push(messages)
    if (fail) throw new Error(fail)
    const text = replies.shift() ?? 'Okay.'
    for (const word of text.split(/(?<= )/)) {
      if (msPerToken) await new Promise((r) => clock.setTimeout(r, msPerToken))
      if (signal?.aborted) return
      yield word
    }
  }
  llm.calls = calls
  return llm
}

export function createSim({ llm = null, nlu = null, ask = null, ready, mode, emit, limits } = {}) {
  const clock = new FakeClock()
  const sent = []
  const logs = []
  const session = new RelaySession({ send: (m) => { validateOutgoing(m); sent.push(m) }, llm, nlu, ask, ready, mode, emit, clock, log: (o) => logs.push(o), limits })
  const talks = () => {
    const out = []; let cur = ''
    for (const m of sent) {
      if (m.type !== 'text') continue
      cur += m.token
      if (m.last) { out.push(cur.trim()); cur = '' }
    }
    return out
  }
  return {
    session, clock, sent, logs, talks,
    lastTalk: () => talks().at(-1) ?? '',
    ended: () => sent.some((m) => m.type === 'end'),
    async setup(extra = {}) {
      await session.handle({ type: 'setup', sessionId: 'VX_sim', accountSid: 'AC_sim', callSid: 'CA_sim', from: '+15555550100', to: '+15555550199', direction: 'inbound', callStatus: 'RINGING', customParameters: {}, ...extra })
      await flush()
    },
    async say(text, last = true) { await session.handle({ type: 'prompt', voicePrompt: text, lang: 'en-US', last }); await flush() },
    async interrupt(heard, ms = 400) { await session.handle({ type: 'interrupt', utteranceUntilInterrupt: heard, durationUntilInterruptMs: ms }); await flush() },
    async dtmf(digit) { await session.handle({ type: 'dtmf', digit }); await flush() },
  }
}

// Opens a WebSocket to a Durable Object without workerd: `say` plays Twilio's (or a viewer's) messages, `sent` is what comes back.
export function openSocket(session, request) {
  const sent = [], on = {}; let dead = false
  const server = { accept() {}, close(code) { server.closed = code }, send(m) { if (dead) throw new Error('socket closed'); sent.push(JSON.parse(m)) }, addEventListener: (k, f) => { on[k] = f } }
  const { Response: Real, WebSocketPair: pair } = globalThis
  globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = server } }
  globalThis.Response = class extends Real { constructor(b, i) { super(b, i?.status === 101 ? {} : i) } } // Node refuses status 101
  try { session.fetch(request) } finally { globalThis.Response = Real; globalThis.WebSocketPair = pair }
  return { sent, server, say: (m) => on.message({ data: JSON.stringify(m) }), drop: () => { dead = true; on.close?.() }, talks: () => sent.filter((m) => m.type === 'text' && m.token).map((m) => m.token.trim()) }
}

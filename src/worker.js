// Cloudflare Worker: Twilio webhooks, the ConversationRelay WebSocket (one Durable Object per call),
// and a guard Durable Object for the kill switch and the per-caller daily cap.
// workerd treats every named export as an entrypoint, so only the handler and the Durable Object classes are exported.
import { RelaySession } from './relay.js'
import { validSignature, connectTwiml, sayHangupTwiml, hangupTwiml, hashCaller } from './twilio.js'
import { workersAI, DEFAULT_MODEL } from './llm.js'

const GREETING = 'Hi, this is Second Opinion, an automated helper for checking suspicious calls. You never need to tell me any codes or card numbers. Who called you, and what did they want?'
const PAUSED = 'Second Opinion is paused right now. Please hang up, and call the company yourself on a number you trust. Goodbye.'
const CAPPED = "You've reached today's limit for this line. Please hang up, and call the company yourself on a number you trust. Goodbye."

const xml = (body) => new Response(body, { headers: { 'content-type': 'text/xml' } })
const json = (obj) => Response.json(obj)
const status = (code, text) => new Response(text ?? String(code), { status: code })

async function signedForm(request, env) {
  const params = new URLSearchParams(await request.text())
  return (await validSignature(env.TWILIO_AUTH_TOKEN, request.headers.get('X-Twilio-Signature'), request.url, params)) ? params : null
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const guard = (path, body) => env.GUARD.get(env.GUARD.idFromName('guard'))
      .fetch(`https://guard${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
    const route = `${request.method} ${url.pathname}`

    if (route === 'GET /') return new Response('Second Opinion is running.\n')

    if (route === 'POST /twilio/voice') {
      const p = await signedForm(request, env)
      if (!p) return status(403)
      const caller = await hashCaller(env.CALLER_HASH_SALT ?? '', p.get('From') ?? '')
      const admit = await (await guard('/admit', { caller })).json()
      if (!admit.ok) return xml(sayHangupTwiml(admit.reason === 'paused' ? PAUSED : CAPPED))
      const call = encodeURIComponent(p.get('CallSid') ?? '')
      return xml(connectTwiml({ wsUrl: `wss://${url.host}/relay?call=${call}`, actionUrl: `https://${url.host}/twilio/connect-action`, greeting: GREETING }))
    }

    if (route === 'POST /twilio/connect-action') return (await signedForm(request, env)) ? xml(hangupTwiml()) : status(403)

    if (url.pathname === '/relay') {
      if (request.headers.get('Upgrade') !== 'websocket') return status(426, 'expected a websocket')
      const sig = request.headers.get('X-Twilio-Signature')
      const ok = (await validSignature(env.TWILIO_AUTH_TOKEN, sig, `wss://${url.host}${url.pathname}${url.search}`, {}))
        || (await validSignature(env.TWILIO_AUTH_TOKEN, sig, request.url, {}))
      const call = url.searchParams.get('call')
      if (!ok || !call) return status(403)
      return env.CALLS.get(env.CALLS.idFromName(call)).fetch(request)
    }

    if (route === 'POST /twilio/usage-alarm') {
      if (!(await signedForm(request, env))) return status(403)
      await guard('/kill', { on: true, reason: 'usage-alarm' })
      if (env.SUSPEND_ON_ALARM === 'true' && env.TWILIO_ACCOUNT_SID) {
        // Twilio's documented circuit breaker: the (sub)account suspends itself; reversible in the Console.
        await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}.json`, {
          method: 'POST', body: new URLSearchParams({ Status: 'suspended' }),
          headers: { Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
        })
      }
      console.log(JSON.stringify({ event: 'usage_alarm' }))
      return new Response('ok')
    }

    if (url.pathname === '/admin/guard') {
      if (!env.ADMIN_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.ADMIN_TOKEN}`) return status(403)
      if (request.method === 'POST') await guard('/kill', { on: Boolean((await request.json()).kill), reason: 'admin' })
      return guard('/status')
    }

    return status(404)
  },
}

export class Guard {
  constructor(state, env) {
    this.storage = state.storage
    this.max = Number(env.MAX_CALLS_PER_CALLER_PER_DAY ?? 6)
    this.now = () => Date.now()
  }

  async fetch(request) {
    const path = new URL(request.url).pathname
    const body = request.method === 'POST' ? await request.json() : {}
    const day = new Date(this.now()).toISOString().slice(0, 10)
    if (path === '/admit') {
      if (await this.storage.get('kill')) return json({ ok: false, reason: 'paused' })
      await this.#cleanup(day)
      const key = `cap:${day}:${body.caller}`
      const n = (await this.storage.get(key)) ?? 0
      if (n >= this.max) return json({ ok: false, reason: 'cap' })
      await this.storage.put(key, n + 1)
      return json({ ok: true })
    }
    if (path === '/kill') {
      await this.storage.put('kill', body.on ? { at: this.now(), reason: body.reason ?? null } : false)
      return json({ kill: Boolean(body.on) })
    }
    if (path === '/status') {
      const today = await this.storage.list({ prefix: `cap:${day}:` })
      return json({ kill: Boolean(await this.storage.get('kill')), callersToday: today.size })
    }
    return status(404)
  }

  // Keeps today's and yesterday's counters only.
  async #cleanup(day) {
    if ((await this.storage.get('cleanup')) === day) return
    const yesterday = new Date(this.now() - 86400000).toISOString().slice(0, 10)
    for (const key of (await this.storage.list({ prefix: 'cap:' })).keys()) if (key.slice(4, 14) < yesterday) await this.storage.delete(key)
    await this.storage.put('cleanup', day)
  }
}

export class CallSession {
  constructor(state, env) {
    this.env = env
    this.tag = state.id.toString().slice(0, 12)
    this.session = null
    this.closeTimer = null
  }

  fetch() {
    const { 0: client, 1: server } = new WebSocketPair()
    server.accept()
    const send = (m) => { try { server.send(JSON.stringify(m)) } catch { /* socket already gone */ } }
    clearTimeout(this.closeTimer)
    if (this.session && !this.session.closed) this.session.setSend(send) // applicationReconnect: same call, new socket
    else {
      const { AI, AI_MODEL } = this.env
      this.session = new RelaySession({
        send,
        llm: AI && AI_MODEL !== 'off' ? workersAI(AI, AI_MODEL || DEFAULT_MODEL) : null,
        log: (o) => console.log(JSON.stringify({ ...o, call: this.tag })),
      })
    }
    server.addEventListener('message', (e) => {
      let msg
      try { msg = JSON.parse(e.data) } catch { return }
      this.session.handle(msg)
    })
    server.addEventListener('close', () => {
      // Wait briefly for a reconnect before closing the conversation.
      if (this.session?.send === send) this.closeTimer = setTimeout(() => this.session.close(), 15000)
    })
    return new Response(null, { status: 101, webSocket: client })
  }
}

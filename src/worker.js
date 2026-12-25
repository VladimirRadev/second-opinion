// Cloudflare Worker: Twilio webhooks, the ConversationRelay WebSocket (one Durable Object per call),
// and a guard Durable Object for the kill switch and the per-caller daily cap.
// workerd treats every named export as an entrypoint, so only the handler and the Durable Object classes are exported.
import { RelaySession } from './relay.js'
import { validSignature, connectTwiml, sayHangupTwiml, hangupTwiml, hashCaller, isWithheld } from './twilio.js'
import { modelAnswers, workersAI, workersAsk, workersNLU, DEFAULT_MODEL, NLU_MODEL } from './llm.js'
import { DOOR_GREETING, FAILED } from './dialogue.js'
import { voiceToken } from './token.js'

const GREETING = 'Hi, this is Second Opinion, an automated helper for checking suspicious calls. You never need to tell me any codes or card numbers. Who called you, and what did they want?'
// A merged call has no greeting of Twilio's: the session announces the line, after it knows that the model answers.
const GREETINGS = { solo: GREETING, door: DOOR_GREETING, join: null }
const PAUSED = 'Second Opinion is paused right now. Please hang up, and call the company yourself on a number you trust. Goodbye.'
const CAPPED = "You've reached today's limit for this line. Please hang up, and call the company yourself on a number you trust. Goodbye."
const WEB_CAPPED = 'Browser calls have reached their limit for today. Please try again tomorrow.'

const xml = (body) => new Response(body, { headers: { 'content-type': 'text/xml' } })
const json = (obj, code = 200) => Response.json(obj, { status: code })
const status = (code, text) => new Response(text ?? String(code), { status: code })

const guardOf = (env) => (path, body) => env.GUARD.get(env.GUARD.idFromName('guard'))
  .fetch(`https://guard${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })

async function signedForm(request, env) {
  const params = new URLSearchParams(await request.text())
  return (await validSignature(env.TWILIO_AUTH_TOKEN, request.headers.get('X-Twilio-Signature'), request.url, params)) ? params : null
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const guard = guardOf(env)
    const route = `${request.method} ${url.pathname}`

    // The call page itself (public/) is served by Workers static assets before this code runs.
    if (route === 'GET /health') return new Response('Second Opinion is running.\n')

    const web = { accountSid: env.TWILIO_ACCOUNT_SID, keySid: env.TWILIO_API_KEY_SID, keySecret: env.TWILIO_API_KEY_SECRET, appSid: env.TWILIO_TWIML_APP_SID }
    const webReady = Object.values(web).every(Boolean)
    if (route === 'GET /config') return json({ phone: env.PHONE_NUMBER || null, browserCalls: webReady, greeting: GREETING })

    // A short-lived token that lets this browser call our TwiML App once; capped per IP and per day.
    if (route === 'POST /token') {
      if (request.headers.get('Origin') !== url.origin) return status(403)
      if (!webReady) return json({ error: 'Browser calls are not switched on yet.' }, 503)
      const ip = await hashCaller(env.CALLER_HASH_SALT ?? '', request.headers.get('CF-Connecting-IP') ?? '')
      const admit = await (await guard('/admit', { caller: `web:${ip}`, global: 'web', globalMax: Number(env.WEB_CALLS_PER_DAY ?? 40) })).json()
      if (!admit.ok) return json({ error: admit.reason === 'paused' ? PAUSED : WEB_CAPPED }, 429)
      const identity = `web-${crypto.randomUUID().slice(0, 8)}`
      return json({ token: await voiceToken({ ...web, identity }), identity })
    }

    if (route === 'POST /twilio/voice') {
      const p = await signedForm(request, env)
      if (!p) return status(403)
      const from = p.get('From') ?? '', page = from.startsWith('client:')
      // Everybody who hides the number looks like one caller, so they share a larger counter.
      const admit = await (await guard('/admit', !page && isWithheld(from) ? { caller: 'withheld', max: Number(env.WITHHELD_CALLS_PER_DAY ?? 40) } : { caller: await hashCaller(env.CALLER_HASH_SALT ?? '', from) })).json()
      if (!admit.ok) return xml(sayHangupTwiml(admit.reason === 'paused' ? PAUSED : CAPPED))
      const call = encodeURIComponent(p.get('CallSid') ?? '')
      // A phone caller may be alone or may merge us into another call; the page says which of the two it wants to show.
      const mode = !page ? 'door' : p.get('mode') === 'join' ? 'join' : 'solo'
      return xml(connectTwiml({ wsUrl: `wss://${url.host}/relay?call=${call}&mode=${mode}`, actionUrl: `https://${url.host}/twilio/connect-action`, greeting: GREETINGS[mode], mode }))
    }

    if (route === 'POST /twilio/connect-action') {
      const p = await signedForm(request, env)
      if (!p) return status(403)
      return xml(p.get('SessionStatus') === 'failed' ? sayHangupTwiml(FAILED) : hangupTwiml())
    }

    if (url.pathname === '/relay') {
      if (request.headers.get('Upgrade') !== 'websocket') return status(426, 'expected a websocket')
      const sig = request.headers.get('X-Twilio-Signature')
      const ok = (await validSignature(env.TWILIO_AUTH_TOKEN, sig, `wss://${url.host}${url.pathname}${url.search}`, {}))
        || (await validSignature(env.TWILIO_AUTH_TOKEN, sig, request.url, {}))
      const call = url.searchParams.get('call')
      if (!ok || !call) return status(403)
      return env.CALLS.get(env.CALLS.idFromName(call)).fetch(request)
    }

    // Live view for the browser that placed the call: redacted transcript, signals, verdict, reply times.
    // shortcut: the CallSid (34 random characters, known only to Twilio and that browser) is the only key; add a signed ticket if phone callers ever get a viewer.
    if (url.pathname === '/live') {
      const call = url.searchParams.get('call') ?? ''
      if (request.headers.get('Upgrade') !== 'websocket') return status(426, 'expected a websocket')
      if (!/^CA[0-9a-f]{32}$/.test(call)) return status(403)
      return env.CALLS.get(env.CALLS.idFromName(call)).fetch(request)
    }

    if (route === 'POST /twilio/usage-alarm') {
      const p = await signedForm(request, env)
      if (!p) return status(403)
      // A daily Usage Trigger is a daily budget: its pause ends at the next UTC day. Any other trigger pauses until unpaused by hand.
      const daily = p.get('Recurring') === 'daily'
      await guard('/kill', { on: true, reason: daily ? 'usage-alarm-daily' : 'usage-alarm' })
      if (!daily && env.SUSPEND_ON_ALARM === 'true' && env.TWILIO_ACCOUNT_SID) {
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
    this.maxQuestions = Number(env.JOIN_QUESTIONS_PER_DAY ?? 280)
    this.maxFromPage = Number(env.JOIN_QUESTIONS_PAGE_PER_DAY ?? 100)
    this.now = () => Date.now()
  }

  async fetch(request) {
    const path = new URL(request.url).pathname
    const body = request.method === 'POST' ? await request.json() : {}
    const day = new Date(this.now()).toISOString().slice(0, 10)
    if (path === '/admit') {
      if (await this.#paused(day)) return json({ ok: false, reason: 'paused' })
      await this.#cleanup(day)
      const key = `cap:${day}:${body.caller}`
      const n = (await this.storage.get(key)) ?? 0
      if (n >= (body.max ?? this.max)) return json({ ok: false, reason: 'cap' })
      const gkey = body.global && `cap:${day}:global:${body.global}`
      const g = gkey ? ((await this.storage.get(gkey)) ?? 0) : 0
      if (gkey && g >= body.globalMax) return json({ ok: false, reason: 'cap' })
      await this.storage.put(key, n + 1)
      if (gkey) await this.storage.put(gkey, g + 1)
      return json({ ok: true })
    }
    // One more question to the model in a merged call. ok: it fits into the day's share. A phone call that has begun is finished
    // all the same (counted, not stopped); the page has a small share of its own and stops there, so that it cannot shut out callers.
    if (path === '/question') {
      const key = `cap:${day}:global:questions`, n = (await this.storage.get(key)) ?? 0, fromPage = (await this.storage.get(`${key}:page`)) ?? 0
      const ok = n < this.maxQuestions && !(body.page && fromPage >= this.maxFromPage) && !(await this.#paused(day))
      if (ok || !(body.joining || body.page)) await this.storage.put(key, n + 1)
      if (ok && body.page) await this.storage.put(`${key}:page`, fromPage + 1)
      return json({ ok })
    }
    if (path === '/kill') {
      const cur = await this.storage.get('kill')
      // A daily alarm must not turn a stronger pause (by hand, or a one-off alarm) into one that ends at midnight UTC.
      if (body.on && body.reason === 'usage-alarm-daily' && cur && cur.reason !== 'usage-alarm-daily') return json({ kill: true })
      await this.storage.put('kill', body.on ? { at: this.now(), reason: body.reason ?? null } : false)
      return json({ kill: Boolean(body.on) })
    }
    if (path === '/status') {
      const today = await this.storage.list({ prefix: `cap:${day}:` })
      return json({ kill: await this.#paused(day), callersToday: [...today.keys()].filter((k) => !k.includes(':global:')).length, webCallsToday: today.get(`cap:${day}:global:web`) ?? 0, joinQuestionsToday: today.get(`cap:${day}:global:questions`) ?? 0, joinQuestionsFromPageToday: today.get(`cap:${day}:global:questions:page`) ?? 0 })
    }
    return status(404)
  }

  // A pause from the daily usage alarm ends at the next UTC day; every other pause stays until lifted.
  async #paused(day) {
    const kill = await this.storage.get('kill')
    if (kill?.reason === 'usage-alarm-daily' && new Date(kill.at).toISOString().slice(0, 10) < day) {
      await this.storage.put('kill', false)
      return false
    }
    return Boolean(kill)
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
    this.socket = null // Twilio's, once its setup message is here
    this.outbox = []   // said while there was no socket
    this.closeTimer = null
    this.watchers = new Set()
    this.events = []
  }

  // Sends one live-view event to the watching browser(s); keeps the last 40 for a late watcher.
  emit(e) {
    const m = JSON.stringify({ ...e, at: Date.now() })
    this.events.push(m)
    if (this.events.length > 40) this.events.shift()
    for (const w of this.watchers) try { w.send(m) } catch { this.watchers.delete(w) }
  }

  // Twilio opens a new socket after a drop: what the line said in between is said then, not lost.
  send(m) {
    try { this.socket.send(JSON.stringify(m)) } catch { this.outbox.push(m) }
  }

  fetch(request) {
    const { 0: client, 1: server } = new WebSocketPair()
    server.accept()
    if (new URL(request.url).pathname === '/live') {
      if (this.watchers.size >= 3) server.close(1008, 'too many viewers')
      else {
        this.watchers.add(server)
        for (const m of this.events) server.send(m)
        server.addEventListener('close', () => this.watchers.delete(server))
      }
      return new Response(null, { status: 101, webSocket: client })
    }
    clearTimeout(this.closeTimer)
    this.socket = null; this.current = server
    if (!this.session || this.session.closed) { // else applicationReconnect: same call, new socket
      this.outbox = []
      const { AI, AI_MODEL, NLU_MODEL: nluModel } = this.env
      const mode = new URL(request.url).searchParams.get('mode')
      const on = AI && AI_MODEL !== 'off'
      const ask = on && nluModel !== 'off' ? workersAsk(AI, nluModel || NLU_MODEL) : null
      const page = mode === 'join'
      const count = async (joining) => (await (await guardOf(this.env)('/question', { joining, page })).json()).ok
      this.session = new RelaySession({
        send: (m) => this.send(m),
        llm: on ? workersAI(AI, AI_MODEL || DEFAULT_MODEL) : null,
        nlu: on && nluModel !== 'off' ? workersNLU(AI, nluModel || NLU_MODEL) : null,
        ask: ask && (async (text) => {
          const counted = count(false)
          if (page) { if (!(await counted)) throw new Error('the page has used its share of today') } else counted.catch(() => {})
          return ask(text)
        }),
        ready: async () => Boolean(ask) && (await count(true)) && modelAnswers(ask),
        // The page has merged the calls already: a door without the wait.
        mode: mode === 'join' ? 'door' : GREETINGS[mode] ? mode : 'solo',
        limits: mode === 'join' ? { doorMs: 0 } : {},
        emit: (e) => this.emit(e),
        log: (o) => console.log(JSON.stringify({ ...o, call: this.tag })),
      })
    }
    server.addEventListener('message', (e) => {
      let msg
      try { msg = JSON.parse(e.data) } catch { return }
      if (this.socket !== server) { this.socket = server; for (const m of this.outbox.splice(0)) this.send(m) }
      this.session.handle(msg)
    })
    server.addEventListener('close', () => {
      // Wait briefly for a reconnect before closing the conversation.
      if (this.current !== server) return
      this.socket = null
      this.closeTimer = setTimeout(() => this.session.close(), 15000)
    })
    return new Response(null, { status: 101, webSocket: client })
  }
}

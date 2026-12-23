// Pipes one telephone recording to Deepgram nova-3 (streaming) on Workers AI: the speech model ConversationRelay uses by default.
// Run locally: npx wrangler dev -c bench/join/wrangler.jsonc --port 8799   (the AI binding is remote)
import { workersAsk } from '../../src/llm.js'

export default {
  async fetch(req, env) {
    // POST ["text", ...] -> [{ ask, ms }]: the model's answer for each piece of transcript (join mode's second pair of ears).
    if (req.method === 'POST') {
      const ask = workersAsk(env.AI, new URL(req.url).searchParams.get('m') || undefined), out = []
      for (const t of await req.json()) { const t0 = Date.now(); let a; try { a = await ask(t) } catch (e) { a = `ERR ${e.message}` } out.push({ ask: a, ms: Date.now() - t0 }) }
      return Response.json(out)
    }
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 })
    const { model = 'nova-3', ...params } = Object.fromEntries(new URL(req.url).searchParams)
    const up = await env.AI.run(`@cf/deepgram/${model}`, params, { websocket: true })
    if (!up.webSocket) return new Response(`no upstream socket: ${up.status} ${await up.text?.()}`, { status: 502 })
    const { 0: client, 1: server } = new WebSocketPair()
    const u = up.webSocket
    u.accept(); server.accept()
    server.addEventListener('message', (e) => { try { u.send(e.data) } catch { /* closed */ } })
    u.addEventListener('message', (e) => { try { server.send(e.data) } catch { /* closed */ } })
    server.addEventListener('close', () => { try { u.close() } catch { /* closed */ } })
    u.addEventListener('close', () => { try { server.close(1000) } catch { /* closed */ } })
    return new Response(null, { status: 101, webSocket: client })
  },
}

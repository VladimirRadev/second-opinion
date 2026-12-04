# Second Opinion

A phone line you call right after a call that felt wrong. It asks a few short questions, lets you interrupt it at
any time, matches what you heard against known scam patterns from official sources (FTC, FCC, SSA Office of the
Inspector General, US Postal Inspection Service), and tells you how it looks and the one safe thing to do next.

It never asks for codes, PINs, passwords or card numbers. If you say one, it is removed from the transcript before
anything else sees it, and it is never stored.

Built for the Twilio Voice AI Hackathon with Twilio ConversationRelay, Cloudflare Workers and Durable Objects, and
Workers AI (Llama 3.3 70B).

## How a call works

1. Twilio receives the call and posts to `POST /twilio/voice`. The Worker checks Twilio's request signature, checks
   the kill switch and the per-caller daily cap (it stores only a salted hash of the number), and answers with TwiML
   `<Connect><ConversationRelay>`.
2. Twilio opens a WebSocket to `/relay?call=<CallSid>`. The Worker checks the signature again and hands the socket to
   a Durable Object for that call, which keeps the conversation state for as long as the call lasts.
3. Twilio turns speech into text and sends `prompt` messages. The dialogue engine (`src/dialogue.js`) decides the
   reply: the next question, a verdict, or a goodbye. The decision is made by code, not by the model.
4. The model only words the decided reply. Its output streams back sentence by sentence; every sentence passes a
   filter that blocks requests for secrets and replaces long numbers. If the model is slow (no first word within
   1.5 seconds), fails, or is out of its free allowance, the built-in template reply is spoken instead.
5. When the caller talks over the agent, Twilio sends `interrupt` with what was actually heard. The current reply is
   cancelled at once, and if the safe step was not heard yet, it is repeated in the next reply.
6. Keypad: 1 repeats the advice, 0 ends the call. After 12 seconds of silence it asks once if you are still there;
   calls are limited to 6 minutes.

## Code

| Path | What it does |
|---|---|
| `src/redact.js` | Removes codes, card and account numbers, IBANs, e-mail addresses and spoken digit runs |
| `src/patterns.js` | Scam-pattern library (bank, family emergency, government, delivery, tech support, prize, investment) with sources |
| `src/dialogue.js` | Questions, verdict, aftercare when something was already shared, barge-in recovery |
| `src/llm.js` | Prompt, Workers AI stream parser, output filter |
| `src/relay.js` | One ConversationRelay session: message handling, streaming, cancel, timers, metrics |
| `src/twilio.js` | Request signature check, TwiML |
| `src/worker.js` | Routes, the `CallSession` and `Guard` Durable Objects |
| `test/sim.js` | In-process ConversationRelay simulator with a fake clock; checks every outgoing message against Twilio's schema |
| `scripts/sim-ws.mjs` | Plays Twilio's side of whole calls over real HTTP and WebSocket against a running Worker |

## Run it

Needs Node 22 or newer. No dependencies; the tests use Node's built-in runner.

```sh
npm test                                    # unit and simulator tests
cp .dev.vars.example .dev.vars              # local secrets; AI_MODEL=off uses templates only
npx wrangler dev                            # local Worker on http://127.0.0.1:8787
node scripts/sim-ws.mjs http://127.0.0.1:8787 all   # three simulated calls over a real WebSocket
```

## Deploy

```sh
npx wrangler secret put TWILIO_AUTH_TOKEN   # auth token of the Twilio (sub)account that owns the number
npx wrangler secret put CALLER_HASH_SALT    # any long random string
npx wrangler secret put ADMIN_TOKEN         # for GET/POST /admin/guard (pause and unpause the line)
npx wrangler deploy
```

In the Twilio Console, set the phone number's "A call comes in" webhook to `POST https://<worker>/twilio/voice`.
Optionally create a Usage Trigger whose callback is `https://<worker>/twilio/usage-alarm`: it pauses the line, and
with `TWILIO_ACCOUNT_SID` set and `SUSPEND_ON_ALARM="true"` it also suspends the subaccount.

## Privacy

- No recordings and no transcripts are stored. Logs hold one metrics line per call (turns, interruptions, fallbacks,
  first-word latency, verdict, pattern names) and no phone numbers or caller words.
- The daily cap keeps only a salted hash of the caller's number, deleted after two days.
- This is an automated helper, not a bank, a company or an authority. It never says a call is safe.

## License

MIT

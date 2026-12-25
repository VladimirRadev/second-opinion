# Second Opinion

[![tests](https://github.com/VladimirRadev/second-opinion/actions/workflows/ci.yml/badge.svg)](https://github.com/VladimirRadev/second-opinion/actions/workflows/ci.yml)
[![live check](https://github.com/VladimirRadev/second-opinion/actions/workflows/live-check.yml/badge.svg)](https://github.com/VladimirRadev/second-opinion/actions/workflows/live-check.yml)

**A phone line you call right after a call that felt wrong.** "Your bank" wanted the code they just texted you. Your
"grandson" needs bail money tonight and begged you not to tell his parents. Before you act, call Second Opinion: a calm
voice agent asks two or three short questions, matches your answers to the scam patterns published by the FTC, FCC,
SSA Office of the Inspector General and US Postal Inspection Service, and tells you how it looks and the one safe
thing to do next. You can talk over it at any time. It never asks for codes, PINs, passwords or card numbers.

Built for the [Twilio Voice AI Hackathon](https://twilio.devpost.com/) (Track 1, Voice AI Agent) with **Twilio
ConversationRelay**, the **Twilio Voice JavaScript SDK**, Cloudflare Workers, Durable Objects and Workers AI.

## Try it

- **In your browser:** open **https://second-opinion.vladimirradev.workers.dev**, press *Call Second Opinion* and
  allow the microphone. The panel on the right shows what the agent heard (the codes it recognises are blacked out), the warning signs it
  picked up, its verdict and how fast it answered.
- **By phone:** call **+1 (681) 221-5154** (a US number). At most 6 calls per caller and day, 4 minutes each.
- **Demo video (2:53):** https://youtu.be/i0ZkcUHCL34 (three real calls through Twilio ConversationRelay).

A 30-second test for judges: say *"Someone from my bank's fraud team asked me to read back the code they just texted
me."* You should hear "Stop there: please don't share that code with anyone" at once, then the verdict and the safe
step. Then try *"My grandson called crying, he needs bail money and asked me not to tell his parents"*, answer its
questions, and talk over the verdict with *"But he sounded exactly like him"*: it stops, answers, and repeats the safe
step you did not hear. Press **1** to hear the advice again, **0** to end the call.

## For judges: each criterion and where to see it

| Criterion | What to look at | Where |
|---|---|---|
| Technological implementation | ConversationRelay with `interruptible="speech"`, `ignoreBackchannel`, `echoPromptFiltering`, DTMF, `applicationReconnect`, scam-vocabulary `hints`; token streaming sentence by sentence; barge-in that keeps only `utteranceUntilInterrupt`; Llama 3.3 70B labels the words within a 1.0 s budget while a filler plays | Live call, panel on the right; `src/relay.js`, `src/twilio.js`; "Measured" below |
| Design | Red flags answered first, at most two or three questions, a verdict with one safe step, a missed step repeated after an interruption, keypad 1 and 0, gentle silence handling, a fixed-text fallback so the line never goes silent | The 30-second test above; `src/dialogue.js` |
| Potential impact | Older adults and their families, the minute after a scam call; $3.5 billion lost to imposter scams in 2025 (FTC) | "Why" below; the demo video |
| Innovation | Called after the call, not a call screener; the AI listens, fixed sourced rules decide; it never asks for secrets, and codes are blacked out before the language model reads the text (one can slip through) | "What makes it different" below |
| Presentation | Three real calls through Twilio in the video, the first one in the opening seconds | https://youtu.be/i0ZkcUHCL34 |

How Twilio powers it, in one line: the caller reaches Twilio (a phone number or the Voice JavaScript SDK in the page),
Twilio ConversationRelay turns speech into text and our text back into speech, handles turn-taking and interruptions,
and talks to our Cloudflare Worker over one WebSocket per call.

## Why

People reported losing **$3.5 billion to imposter scams in 2025** (nearly one in three fraud reports were about them), and about
**$16 billion to fraud overall**, the highest on record
([FTC, 15 June 2026](https://www.ftc.gov/news-events/news/press-releases/2026/06/ftc-data-show-people-reported-losing-3-point-5-billion-imposter-scams-2025)).
The scammer's main tool is time pressure: stay on the line, act now, tell no one. The moment that decides the loss is
the minute after the call, when the person is alone with the decision. Second Opinion is built for that minute, for
older adults and anyone who is not online all day; families can put the number on the fridge. It is a phone call
because the scam happened on the phone and the victim is still holding it.

## What makes it different

- **It works after the call, not as a call screener.** It breaks the scammer's urgency with a second voice and one
  concrete safe step ("Hang up and call the number on the back of your card yourself").
- **AI listens, rules decide.** A language model understands the caller's own words ("he wanted me to tell him the
  message my phone just got" is a code request, although no keyword rule matches it). The verdict and every piece of advice are fixed,
  sourced sentences chosen by a deterministic engine, so the advice a frightened person acts on is never improvised.
- **It protects first.** When a red flag is heard (a code, a card number, remote access, a "safe account", gift cards,
  a cash courier), the protective sentence is spoken before anything else, without waiting for the model.
- **It never asks for secrets.** Codes are blacked out before the language model reads the text. Spoken codes come in
  many forms, so one can slip through. The same filter looks for card numbers, IBANs, e-mail addresses and passwords,
  and runs before the live view too; when it finds something, the agent tells the caller to stop.

## How a call works

```mermaid
sequenceDiagram
  participant C as Caller (phone or browser)
  participant T as Twilio Voice + ConversationRelay
  participant W as Cloudflare Worker
  participant D as Durable Object (one per call)
  participant AI as Workers AI
  C->>T: dials the number / presses Call (Voice JS SDK, TwiML App)
  T->>W: POST /twilio/voice (signature checked, caps checked)
  W-->>T: TwiML <Connect><ConversationRelay .../>
  T->>W: WebSocket /relay (signature checked)
  W->>D: hand the socket to this call's object
  T-->>C: greeting (ElevenLabs voice)
  C->>T: speaks
  T->>D: prompt (Deepgram transcript, end of turn)
  D->>D: redact, keyword signals, red flag? speak protective line now
  D->>AI: Llama 3.3 70B labels the words (few-shot, JSON schema)
  D->>D: dialogue engine: next question, verdict, aftercare or goodbye
  D->>AI: Llama 3.1 8B words a question (verdicts stay fixed text)
  D-->>T: text tokens, streamed sentence by sentence
  T-->>C: speech
  C->>T: talks over the agent
  T->>D: interrupt (what was actually heard)
  D->>D: cancel the turn, remember the unheard safe step
```

1. **Webhook.** `POST /twilio/voice` checks Twilio's `X-Twilio-Signature`, the kill switch and the per-caller daily cap
   (only a salted hash of the number is kept, for two days), and answers with `<Connect><ConversationRelay>`:
   `turnDetection`, `interruptible="speech"`, `ignoreBackchannel`, `echoPromptFiltering`, `dtmfDetection`,
   `applicationReconnect` and speech `hints` for scam vocabulary (Zelle, AnyDesk, gift card, Medicare ...).
2. **One Durable Object per call** keeps the conversation for as long as the WebSocket is open, survives a
   ConversationRelay reconnect (same object, same state), and never stores anything after the call.
3. **Each caller turn:** the words are redacted; keyword rules look for signals; if one is a red flag, the protective
   sentence is spoken in about 50 ms. Otherwise a short filler ("Okay.") goes out at once while Llama 3.3 70B labels the
   words with known signal names (1.0 s budget, 1.3 s for the first story; on time-out the keyword rules decide this
   turn and the model's late answer joins the next one). The dialogue engine then
   picks one of: the single most useful next question, the verdict with its reason and safe step, urgent aftercare if
   the caller already paid or shared a code, or a goodbye (with the verdict first if the caller leaves early).
4. **Wording.** Questions are worded by Llama 3.1 8B (acknowledge in at most eight words, then the question word for
   word) and streamed sentence by sentence. Every sentence passes an output filter that blocks requests for secrets,
   "it's safe" and role changes, removes digits, and drops any sentence that uses a word the caller never said
   (apart from a short list of polite words), so the model cannot add a fact. Verdicts, safe steps and facts are always the fixed text. If the
   model is slow, failing or out of its free allowance, the fixed text is spoken: the line never goes silent.
5. **Interruptions.** ConversationRelay stops the speech; the agent cancels the turn at once (late tokens are dropped
   by turn id), keeps only `utteranceUntilInterrupt` as what the caller heard, and if the safe step was cut off, it
   comes back in the next answer ("The most important part: ...").
6. **Silence and limits.** 12 s of silence gets "Are you still there? Take your time.", a second silence a goodbye.
   Calls end after 4 minutes with the most important step repeated.

## Measured

| What | Result | How |
|---|---|---|
| Red flag heard to protective sentence (server) | 38-61 ms in 6 of 6 red-flag turns | 2 rounds of 5 scripted calls against the deployed Worker, `scripts/sim-ws.mjs` |
| Caller's words to the first words (filler or answer) | median 44-50 ms per round | same runs |
| Caller's words to the real answer (model included) | median 0.38-0.42 s, p90 0.92-1.0 s, max 1.55 s (34 turns) | same runs, `replyMs` from the live view |
| End of caller speech to the agent's first sound, real calls | median 0.35 s (8 turns): 5 turns 0.21-0.35 s, 3 turns 2.25-2.76 s when Twilio's turn detection waited for more speech | 3 real browser calls through Twilio ConversationRelay with recorded caller lines, `scripts/browser-call.mjs` |
| Signal labelling, model + keyword rules | precision 0.90, recall 1.00, 15 of 18 exact | 18 labelled caller sentences, `bench/nlu` (Llama 3.3 70B with worked examples; Llama 3.1 8B alone: 0.70 / 0.70) |
| End of caller speech to the agent's first sound, re-check 19 Dec 2026 | 0.80 s, 1.00 s, 2.60 s (1 real browser call, 3 turns; the 2.6 s turn is the first story, which gets the longer 1.3 s model budget) | `scripts/browser-call.mjs` against the deployed line |
| Unit and simulator tests | 98 passing, on every push in GitHub Actions | `npm test` (Node's built-in runner, no dependencies) |

## Safety, privacy and abuse limits

- **Never asks for secrets**; redaction runs on everything sent to the model, logged, shown or spoken.
- **No recordings and no transcripts are stored.** Logs hold one metrics line per call (turns, interruptions,
  fallbacks, model time, verdict, pattern names), no numbers and no caller words. The live view is sent only to the
  browser that placed the call, keyed by its CallSid.
- **Never says a call is safe** and never claims to be a bank or an agency. Danger words ("kidnapped", "threatened to
  hurt") get "If anyone is in danger, hang up and call your local emergency number now."
- **Abuse limits** (following Twilio's guide to securing voice agent demos): Twilio signatures checked on the webhook
  and on the WebSocket handshake; no outbound calling at all; 4-minute call cap; 6 calls per caller number per day;
  browser tokens only from this page, 10-minute lifetime, per-IP and daily caps; a daily Twilio Usage Trigger posts to
  `/twilio/usage-alarm`, which pauses the line for the rest of that UTC day (a daily budget, so one abuser cannot
  spend the credit judges need later; a one-off trigger can also suspend the subaccount); an admin switch pauses it by hand.
- **Prompt injection:** the caller's words are passed as user content, the model is told to ignore instructions in
  them, and its output only words a decision the engine already made.

## Twilio products used

ConversationRelay (speech recognition, text-to-speech, turn detection, interruptions, DTMF, reconnect),
Programmable Voice TwiML (`<Connect>`, `<Say>`, `<Hangup>`), the Voice JavaScript SDK 2.19 with a TwiML App and Access
Tokens (API key), webhook signature validation, and Usage Triggers.

## Code

| Path | What it does |
|---|---|
| `src/redact.js` | Blacks out the codes, passwords, card and account numbers, IBANs and e-mail addresses it recognises |
| `src/patterns.js` | Signals and the scam-pattern library (bank, family emergency, government, delivery, tech support, prize, investment) with sources |
| `src/dialogue.js` | Questions, verdict, aftercare, reporting, barge-in recovery, early goodbye |
| `src/llm.js` | Model labelling (few-shot, JSON schema), question wording, stream parser, output filter |
| `src/relay.js` | One ConversationRelay session: filler, model budget, streaming, cancel, timers, live events, metrics |
| `src/token.js` | Voice SDK Access Token (JWT, HS256) |
| `src/twilio.js` | Request signature check, TwiML |
| `src/worker.js` | Routes, the `CallSession` and `Guard` Durable Objects |
| `public/` | The browser call page (Voice JS SDK 2.19.1, Apache-2.0, vendored) |
| `test/` | Unit tests and an in-process ConversationRelay simulator that checks every outgoing message against Twilio's schema |
| `scripts/sim-ws.mjs` | Plays Twilio's side of whole calls over real HTTP and WebSocket against a running Worker |
| `scripts/browser-call.mjs` | Places a real browser call with recorded caller lines, records both sides and measures voice-to-voice time |
| `bench/nlu/` | The labelling benchmark |

## Run and deploy

Needs Node 22 or newer. No runtime dependencies.

```sh
npm test                                     # unit and simulator tests
cp .dev.vars.example .dev.vars               # local secrets; AI_MODEL=off uses fixed text only
npx wrangler dev                             # local Worker on http://127.0.0.1:8787
node scripts/sim-ws.mjs http://127.0.0.1:8787 all

npx wrangler secret put TWILIO_AUTH_TOKEN    # auth token of the account that owns the number
npx wrangler secret put CALLER_HASH_SALT     # any long random string
npx wrangler secret put ADMIN_TOKEN          # for GET/POST /admin/guard (pause and unpause the line)
# browser calls: TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET, TWILIO_TWIML_APP_SID
npx wrangler deploy
```

In the Twilio Console, point the phone number's "A call comes in" webhook and the TwiML App's Voice URL to
`POST https://<worker>/twilio/voice`. Add a daily Usage Trigger as a daily budget: when the day's spend passes it, the line pauses until the next UTC day.

```sh
curl -X POST "https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID/Usage/Triggers.json" \
  -u "$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN" --data-urlencode "CallbackUrl=https://<worker>/twilio/usage-alarm" \
  --data-urlencode "UsageCategory=totalprice" --data-urlencode "TriggerValue=0.80" --data-urlencode "Recurring=daily"
```

A trigger without `Recurring=daily` pauses the line until you unpause it with `POST /admin/guard {"kill": false}`.

## Sources

Every pattern's reason and safe step follows: FTC [imposter scams](https://consumer.ftc.gov/features/how-avoid-imposter-scams),
[fake emergencies](https://consumer.ftc.gov/articles/scammers-use-fake-emergencies-steal-your-money),
[gift card scams](https://consumer.ftc.gov/articles/avoiding-and-reporting-gift-card-scams),
[tech support scams](https://consumer.ftc.gov/articles/how-spot-avoid-and-report-tech-support-scams),
[government impersonation](https://consumer.ftc.gov/articles/how-avoid-government-impersonation-scam),
[prize scams](https://consumer.ftc.gov/articles/fake-prize-sweepstakes-and-lottery-scams),
[crypto scams](https://consumer.ftc.gov/articles/what-know-about-cryptocurrency-and-scams),
[how to avoid a scam](https://consumer.ftc.gov/articles/how-avoid-scam); FCC
[grandparent scams](https://www.fcc.gov/consumers/scam-alert/grandparent-scams-get-more-sophisticated) and
[caller ID spoofing](https://www.fcc.gov/spoofing); [SSA OIG](https://oig.ssa.gov/scam-awareness/);
[USPIS](https://www.uspis.gov/news/scam-article/smishing).

Second Opinion is an automated helper, not a bank, a company or an authority. It never tells anyone a call was safe.

## License

MIT. The vendored Twilio Voice JavaScript SDK in `public/vendor/` is Apache-2.0 (licence file next to it).

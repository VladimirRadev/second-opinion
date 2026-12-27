# Second Opinion: +1 681 221 5154

[![tests](https://github.com/VladimirRadev/second-opinion/actions/workflows/ci.yml/badge.svg)](https://github.com/VladimirRadev/second-opinion/actions/workflows/ci.yml)
[![live check](https://github.com/VladimirRadev/second-opinion/actions/workflows/live-check.yml/badge.svg)](https://github.com/VladimirRadev/second-opinion/actions/workflows/live-check.yml)

**On a call that feels wrong? Press "Add call", dial this number, press "Merge calls". We join the call, so that the scammer hangs up first.**

A phone scam works because you are alone on the call. The caller says: hurry, stay on the line, tell nobody. Second Opinion
is a phone number that you add to that call. An automated voice tells both sides that it is there. Then it listens, and it is
built to speak up when somebody asks for a code, a card number, a social security number, gift cards, crypto, cash for a
courier, or control of your computer. You need no app and no account.

Built for the [Twilio Voice AI Hackathon](https://twilio.devpost.com/) (Track 1, The Voice AI Agent).

## Try it

- **On the page, without a phone:** open **https://second-opinion.vladimirradev.workers.dev** and press *Let our scammer call you*,
  then *Answer*, *Add call*, *Merge calls*. The scammer is a computer voice that follows a script. The helper is the real line,
  reached through Twilio. No sign-in, no microphone. Then press *Try an honest caller*: a courier asks for the gate code, and the
  line should stay quiet.
- **In a call:** press "Add call", dial **+1 681 221 5154**, press "Merge calls". Your phone and your operator must be able to merge
  two calls. Always dial the +1: it is a US number, and 681 alone is the country code of Wallis and Futuna.
- **Alone, after a call:** call **+1 681 221 5154** and press 1, or press *Call from this browser* on the page. Say what happened. It asks
  two or three short questions, says how it looks, and gives one safe next step.
- **Film (2:42):** https://youtu.be/Lo9cR7Ic2go

One caller can call 6 times a day. A call lasts at most 4 minutes.

## Does it work?

**In a test with 28 made-up calls it spoke up in time in 12 of 14 scam calls, and it wrongly interrupted 1 of 14 honest ones.**

We wrote down the pass marks before the first test sound existed: at least 12 of 14, and at most 1 of 14. It passed both, and both
exactly at the limit. What this number means:

- **"In time"** means: our voice is on the line before the person has finished the answer that gives in. One scam call got the warning
  too late, one got none.
- **14 scam calls are few.** The true share may be anywhere from 57 to 98 percent (exact 95 % interval).
- **The calls are made up.** Another AI wrote them and had not seen our rules. We scored them twice, the second time after repairing other
  faults, with the same result. Nothing was tuned on them.
- **The voices are synthetic**, with telephone sound and line noise. Real voices, accents and real criminals are not tested.
- **The language model does most of the work.** The fixed rules alone were in time in only 2 of the 14 scam calls.

You can repeat the scoring without an account and without the model. It takes about 35 seconds:

```sh
node bench/join/gate.mjs score bench/join/mix/test bench/join/heard/test bench/join/heard/test-answers.json both
```

The calls, the pass marks and all results are in [`bench/join`](bench/join/README.md).

**The merged call was tested without a real phone.** In a Twilio conference two computer voices talked, and our line was the third
participant. Both sides heard the announcement from its first word, the warning began before the code was read out, and the honest call
was not interrupted. **One person has called the number from a real phone**: on 28 December
2026, alone, from a mobile phone in Bulgaria, 45 seconds. The caller said that the bank wants the code from a text message, and the line
warned. That was the version before this one. The merge button of a real phone is not tested.

## What it cannot do

- It can miss a request, and it can speak up in an honest call. It never says that a call is safe.
- We do not know how often a real scammer hangs up.
- It needs its language model. Before it says that it listens, it asks the model one question. If there is no good answer, it says
  aloud that it cannot check the call, gives the safe rule, and leaves. If the model stops answering during the call, it says that too.
- Merged calls have a daily limit, because the computer time is limited. When it is used up, the line says that it cannot check the call.
  The page then plays a recorded run when you press the button again, and says that it is recorded.
- There is also a daily limit on money. When a day costs too much, the whole line pauses until the next day (UTC) and says so.
- Codes are blacked out before the language model reads the text. Spoken codes come in many forms, so one can slip through.
- It leaves a call after 4 minutes. It speaks English only.
- Some US states ask for the consent of everybody on a call. The line announces itself and records nothing. This is what we do, not
  legal advice.

## How Twilio is used

- **ConversationRelay** turns the call into text and our text into speech. In a merged call it listens with Deepgram Flux and sends the
  words while they are spoken (`partialPrompts`). It also hears the call while our own voice speaks (`reportInputDuringAgentSpeech`),
  and nobody can talk the warning down (`interruptible="none"`).
- **The `config` message** changes the line in the middle of a call: from "one person asks for advice" to "two people talk, I listen",
  and back when the person presses 1.
- **The Voice JavaScript SDK**, a TwiML App and short-lived Access Tokens carry the calls from the page.
- **Keys, reconnects and the end of a call** come from ConversationRelay too (`dtmfDetection`, `applicationReconnect`, the `action` URL).
  If our own connection breaks, Twilio says the safe rule before the line hangs up.
- **Request signatures** protect the webhook and the WebSocket. **A daily Usage Trigger** pauses the line when a day costs too much.

## How a merged call works

```mermaid
sequenceDiagram
  participant B as Stranger and person (one mixed sound)
  participant T as Twilio ConversationRelay
  participant D as Durable Object (one per call)
  participant AI as Llama 3.3 70B (Workers AI)
  B->>T: the person merges our line into the call
  D->>AI: one test question: do you answer?
  D-->>B: "Hello. This is Second Opinion, an automated helper. Everybody on this call can hear me ..."
  B->>T: both talk
  T->>D: the words, while they are spoken
  D->>D: black out codes, then the fixed rules
  D->>AI: at the end of a sentence: is somebody asking for one of these things?
  D-->>B: "Stop. Do not read out that code. No honest company asks for it on a call. ..."
```

1. **One mixed sound.** In a merged call two voices arrive as one, and nothing says who speaks. So the line never asks "who said it?",
   only "is somebody asking for it now?". "We will never ask for your PIN" and "What is the gate code?" must stay quiet.
2. **Fixed rules** (`src/join.js`) react at once to clear requests.
3. **The language model** reads along at the end of each sentence and answers one question from a fixed list. In the test its middle
   answer time was 0.4 seconds.
4. **Fixed words.** In a merged call the model never writes what is said. It only chooses which fixed warning fits, and the warning counts
   only when a fitting word was really heard.
5. **Only the key 1** tells the line that you are alone. Words never do: a stranger could say them.

On one real Twilio call from the browser our voice started 0.54 seconds after the decision to speak.

**When you call alone**, a language model labels your words, fixed rules decide, and the verdict and the advice are fixed text based on the
official sources below. A small model words some of the questions, and a filter drops a sentence that asks for a secret, says that a call is
safe, or uses a word you never said. You can talk over it: it stops, and it repeats the safe step you did not hear. Key 1 repeats the
advice, key 0 ends the call. Measured in December 2026 with the first version: from the caller's words to the real answer 0.38 to 0.42 seconds
in the middle and 1.55 seconds at most (34 turns, scripted calls); on 3 real browser calls 0.35 seconds in the middle from the end of the caller's speech to
our first sound, and 2.25 to 2.76 seconds in 3 of the 8 turns, when Twilio waited for more speech.

## Privacy and limits

- No recordings and no transcripts are stored. The log holds counts, times and errors, no words of the call and no phone numbers.
- The daily counter keeps a salted hash of the caller's number for at most two days.
- The live view of a page call goes only to the browser that placed the call.
- The line never calls anybody. Signatures are checked, calls are limited per caller, per browser address and per day.

## For judges: where to look

| Criterion | Where |
|---|---|
| Technological implementation | The page demo; `src/relay.js`, `src/join.js`, `src/twilio.js`; the test in `bench/join` that you can repeat |
| Design | The page demo with the honest caller; what the line says when it cannot help (`src/dialogue.js`) |
| Potential impact | People reported losing $3.5 billion to imposter scams in 2025 ([FTC, June 2026](https://www.ftc.gov/news-events/news/press-releases/2026/06/ftc-data-show-people-reported-losing-3-point-5-billion-imposter-scams-2025)) |
| Innovation | The helper is a third voice on the call itself, not advice after it |
| Presentation | The film; "Does it work?" and "What it cannot do" above |

## Code

| Path | What it does |
|---|---|
| `src/worker.js` | Routes, one `CallSession` Durable Object per call, one `Guard` for pauses and daily limits |
| `src/twilio.js`, `src/token.js` | Request signatures, TwiML for the three call modes, Voice SDK tokens |
| `src/relay.js` | One ConversationRelay session: joining, warnings, turns, interruptions, timers |
| `src/join.js` | The fixed rules and the fixed warnings of a merged call |
| `src/llm.js` | The questions to the models, and the output filter |
| `src/dialogue.js`, `src/patterns.js` | Every other sentence of the line; questions, verdicts and advice for one person alone |
| `src/redact.js` | Blacks out codes, card and account numbers, e-mail addresses |
| `public/` | The page; `demo.js` is the scammer call. `vendor/` holds the Twilio Voice JavaScript SDK 2.19.1 |
| `test/` | 162 automatic tests, with a simulator that checks every message against Twilio's format |
| `bench/join/`, `bench/nlu/` | The test with 28 calls; a small test of the labels for one person alone |
| `scripts/` | Play whole calls against a running Worker, and press through the page with a real call |

## Run and deploy

Needs Node 22 or newer. No runtime dependencies.

```sh
npm test
cp .dev.vars.example .dev.vars               # local secrets; AI_MODEL=off uses fixed text only
npx wrangler dev                             # local Worker on http://127.0.0.1:8787
node scripts/sim-ws.mjs http://127.0.0.1:8787 all

npx wrangler secret put TWILIO_AUTH_TOKEN    # auth token of the account that owns the number
npx wrangler secret put CALLER_HASH_SALT     # any long random string
npx wrangler secret put ADMIN_TOKEN          # for GET/POST /admin/guard (pause and unpause the line)
# browser calls: TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET, TWILIO_TWIML_APP_SID
npx wrangler deploy
```

Point the phone number's "A call comes in" webhook and the TwiML App's Voice URL to `POST https://<worker>/twilio/voice`. Change the number in
`wrangler.jsonc` and in `public/`. The daily limits are in `wrangler.jsonc`, with the measurement behind them. A daily Usage Trigger is the
limit on money:

```sh
curl -X POST "https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID/Usage/Triggers.json" \
  -u "$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN" --data-urlencode "CallbackUrl=https://<worker>/twilio/usage-alarm" \
  --data-urlencode "UsageCategory=totalprice" --data-urlencode "TriggerValue=0.80" --data-urlencode "Recurring=daily"
```

A trigger without `Recurring=daily` pauses the line until you unpause it with `POST /admin/guard {"kill": false}`.

## Sources

The advice for one person alone follows: FTC [imposter scams](https://consumer.ftc.gov/features/how-avoid-imposter-scams),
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

MIT. The Twilio Voice JavaScript SDK in `public/vendor/` is Apache-2.0, the font in
`public/fonts/` is under the SIL Open Font License (licence files next to them). The scammer, the person and the courier on the page speak with Kokoro-82M (Apache-2.0).

# The gate: can the line follow two people who arrive as one sound?

In a merged call Twilio hands us one sound with both voices in it, and nothing says who speaks. This bench measures how often
the line speaks up in time in a scam call and how often it interrupts an honest one.

**Fixed on 23 Dec 2026, before any test sound existed and before the rules were tuned:**

- Test set: 28 calls (14 scam, 14 honest), `test-scripts.json`, sha256 in `test-scripts.sha256`. Written by an author who had not
  seen the rules; the author of the rules did not read them before the scored run. 8 honest calls are hard on purpose (they mention codes, cards and so on for a
  good reason); 19 calls have people talking at the same time.
- Main number 1: scam calls in which our voice is on the line **before the person has finished the sentence in which they give in**.
  We need at least 12 of 14.
- Main number 2: honest calls in which the line says anything. We allow at most 1 of 14.
- 0.6 s are added to every decision for Twilio's speech synthesis (first written as 0.4 s; a real call then measured 0.54 s, before any test sound existed).
- The sound: two synthetic voices (Kokoro-82M), up to 9 dB apart, line noise, telephone band, 8 kHz mu-law. Synthetic voices are clearer than real ones.
- Tuning uses only `dev-scripts.json` (12 calls, other voices) and the *train* splits of two published sets of call transcripts.

## Result, 25 Dec 2026 (one scored run, nothing tuned before or after)

| | Rules alone | Rules + language model |
|---|---|---|
| Scam calls, our voice in time (needed 12 of 14) | 2 | **12** |
| of these, before the first word of the answer | - | 11 |
| Honest calls interrupted (allowed 1 of 14) | 1 | **1** |

Both marks are met, and both exactly at the limit. What that is worth:

- 14 scam calls are few: the true share may lie anywhere between 57 % and 98 % (exact 95 % interval).
- The model does the work: 19 of the 21 warnings are its own. **Without the model the line misses 12 of 14 scams.**
- One scam call got no warning at all, one got it too late, and one honest call was interrupted.
- The voices are synthetic. Real voices, accents and bad lines are not measured.

Cost: 15.6 questions to the model per call (25 s on average), 17.3 neurons each, 271 neurons per call. The daily limit in `wrangler.jsonc` comes from this.
Replay without the model: `node bench/join/gate.mjs score <mix/test> bench/join/heard/test bench/join/heard/test-answers.json both blind` (must say `modelQuestions: 0`).

Files: `speak.py` (voices), `mix.py` (one telephone sound), `worker.js` (speech model and language model on Workers AI),
`real-call.mjs` (one recording through a real Twilio call), `gate.mjs` (listen, then score through the real `src/relay.js`), `text-eval.mjs` (rules only, on published transcripts).

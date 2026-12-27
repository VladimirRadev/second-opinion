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

## Results, 25 Dec 2026 (nothing tuned on this set, before or after)

| | Rules alone | Rules + language model, first run | The same after the review fixes, second run |
|---|---|---|---|
| Scam calls, our voice in time (needed 12 of 14) | 2 | **12** | **12** |
| of these, before the first word of the answer | - | 11 | 11 |
| Honest calls interrupted (allowed 1 of 14) | 1 | **1** | **1** |
| Warnings by the rules / by the model | - | 2 / 19 | 2 / 19 |

Why a second run: a review found codes that were not blacked out before the model reads the text ("482, 159", "forty-eight, twenty-one", ...).
The better redaction changes some of the texts the model saw in the first run, so the first result no longer described the code. The rule, written
down before the run: score once more, ask the model only about texts without a saved answer (26 of them), and keep the result whatever it is.
The second run also counts every other sentence of the line in an honest call as an interruption (hints, a lost model); there was none.

Both marks are met, and both exactly at the limit. What that is worth:

- 14 scam calls are few: the true share may lie anywhere between 57 % and 98 % (exact 95 % interval).
- The model does the work: 19 of the 21 warnings are its own. **Without the model the line misses 12 of 14 scams.**
- One scam call got no warning at all, one got it too late, and one honest call was interrupted.
- The voices are synthetic. Real voices, accents and bad lines are not measured.

Cost: 15.6 questions to the model per call (25 s on average), 17.3 neurons each, 271 neurons per call. The daily limit in `wrangler.jsonc` comes from this.
Replay it yourself, without an account and without the model (about 35 s; it must say `modelQuestions: 0`):

```sh
node bench/join/gate.mjs score bench/join/mix/test bench/join/heard/test bench/join/heard/test-answers.json both
```

`mix/test/` holds the true words and times of every call, `heard/test/` what the speech model heard. The sound files (6 MB) are not in the repository;
`speak.py` and `mix.py` make them again.

## The merged call in a Twilio conference (26 Dec 2026)

`three-way-call.mjs` lets a conference play the operator's bridge. Two legs play computer voices, our line joins as the third, every leg is recorded.
Both sides heard the announcement from its first word, the warning started before the stranger had finished asking for the code, the honest call got
no interruption, and key 1 worked. It found two flaws, both fixed (tests "three-way call 26 Dec" in `test/door.test.js`).
Not covered: no phone and no person took part. The line was reached through its Twilio app, because our account may not dial US numbers. The merge
button of a real phone, the way through an operator and the sound in a real room are not tested.

Files: `speak.py` (voices), `mix.py` (one telephone sound), `worker.js` (speech model and language model on Workers AI),
`real-call.mjs` (one recording through a real Twilio call), `three-way-call.mjs` (a merged call), `gate.mjs` (listen, then score through the real `src/relay.js`), `text-eval.mjs` (rules only, on published transcripts).

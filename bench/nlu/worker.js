// Labelling benchmark: 18 caller utterances with expected signal names. Deploy with `npx wrangler deploy -c bench/nlu/wrangler.jsonc`,
// then GET /?m=<model> (model labels only) or /?union=1&m=<model> (model + keyword rules, as the call uses them). Delete it after.
import { workersNLU } from '../../src/llm.js'
import { detectSignals } from '../../src/patterns.js'
const CASES = [
  ['Who called you, and what did they want?', 'My grandson just called me crying. He says he was in a car accident and he needs money for a lawyer.', ['claim_family']],
  ['Who called you, and what did they want?', 'A lady from the fraud people wanted the six numbers off my phone screen.', ['claim_bank', 'asked_code']],
  ['Who called you, and what did they want?', 'UPS called about a package I ordered last week.', ['claim_delivery', 'self_initiated']],
  ['Did they ask you to pay a fee or click a link?', 'No, they just confirmed the delivery time.', []],
  ['Did they ask you to keep it secret, or not to call anyone else?', 'Yes.', ['pressure_secret']],
  ['Did they ask you to keep it secret, or not to call anyone else?', 'No, he said I could tell anyone.', []],
  ['Who called you, and what did they want?', 'Someone said they were with Medicare and needed to verify my new card before it gets mailed.', ['claim_government']],
  ['Who called you, and what did they want?', 'A guy from Amazon said there was a big order on my account and I should press one.', ['claim_tech']],
  ['Who did they say they were?', 'They said they were from the sheriff and there is a warrant for me unless I pay today.', ['claim_government', 'threat', 'pressure_urgent']],
  ['How did they want you to pay?', 'With Apple cards from Walgreens.', ['pay_giftcard']],
  ['Who called you, and what did they want?', 'I already gave them the code before I got suspicious.', ['asked_code', 'already_shared']],
  ['Who called you, and what did they want?', 'My doctor\'s office called to move my appointment to Tuesday.', []],
  ['Who called you, and what did they want?', 'Someone offered me a crypto platform with returns that cannot lose.', ['claim_invest', 'guaranteed', 'pay_crypto']],
  ['Did they ask you to install an app, or to let them into your computer?', 'They wanted me to download AnyDesk.', ['asked_remote']],
  ['Who called you, and what did they want?', 'It showed my bank\'s real number on the screen, and they said my account is frozen.', ['claim_bank', 'caller_id_trusted', 'threat']],
  ['Is there anything else about that call you want to check?', 'How do I report this?', ['ask_report']],
  ['Who called you, and what did they want?', 'They said I won a car but I have to pay the taxes first.', ['claim_prize', 'fee']],
  ['Who called you, and what did they want?', 'My son called from a new number and asked me to send money by Zelle tonight.', ['claim_family', 'pay_wire', 'pressure_urgent']],
]
export default { async fetch(req, env) {
  const m = new URL(req.url).searchParams.get('m')
  const nlu = workersNLU(env.AI, m)
  let tp = 0, fp = 0, fn = 0, exact = 0; const rows = [], ms = []
  for (const [q, t, want] of CASES) {
    const t0 = Date.now(); let got = []
    try { got = await nlu(q, t) } catch (e) { got = ['ERR ' + e.message] }
    if (new URL(req.url).searchParams.get('union')) got = [...new Set([...got, ...detectSignals(t)])]
    ms.push(Date.now() - t0)
    const w = new Set(want), g = new Set(got)
    const extra = got.filter((x) => !w.has(x)), miss = want.filter((x) => !g.has(x))
    tp += got.length - extra.length; fp += extra.length; fn += miss.length; if (!extra.length && !miss.length) exact++
    rows.push({ t: t.slice(0, 50), extra, miss })
  }
  ms.sort((a, b) => a - b)
  return Response.json({ model: m, precision: +(tp / (tp + fp)).toFixed(3), recall: +(tp / (tp + fn)).toFixed(3), exact: `${exact}/${CASES.length}`, p50: ms[ms.length >> 1], p90: ms[Math.floor(ms.length * 0.9)], errors: rows.filter((r) => r.extra.length || r.miss.length) })
} }

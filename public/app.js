// Browser call page: Twilio Voice JavaScript SDK call to the same ConversationRelay agent as the phone line,
// plus a live view of what the agent heard (redacted on the server), the warning signs and its verdict.
const $ = (id) => document.getElementById(id)
const SIGNS = {
  claim_bank: 'Says: your bank', claim_family: 'Says: family member', claim_government: 'Says: government', claim_delivery: 'Says: delivery company',
  claim_tech: 'Says: tech support', claim_prize: 'Says: you won a prize', claim_invest: 'Says: investment',
  asked_code: 'Asked for a code or PIN', asked_card: 'Asked for card or account numbers', asked_remote: 'Wants remote access',
  pay_giftcard: 'Wants gift cards', pay_crypto: 'Wants crypto', pay_wire: 'Wants a wire or app transfer', pay_cash_courier: 'Cash courier',
  safe_account: 'Move money to a "safe account"', pressure_secret: 'Keep it secret', pressure_urgent: 'Rushing you', threat: 'Threats',
  fee: 'A fee to release something', link: 'A link to click', guaranteed: 'Guaranteed profit', caller_id_trusted: 'Trusted caller ID',
  already_shared: 'Already shared or paid', self_initiated: 'You ordered or entered it', danger: 'Someone in danger',
}
const DECISIVE = new Set(['asked_code', 'asked_card', 'asked_remote', 'safe_account', 'pay_giftcard', 'pay_cash_courier', 'already_shared', 'danger'])
const VERDICT = { likely_scam: 'Likely scam', suspicious: 'Suspicious: check it yourself', no_clear_signs: 'No clear scam signs, but verify it yourself' }

let device = null, call = null, live = null, cfg = {}, started = 0, tick = null
const fromModel = new Set()

function status(text, error = false) { $('status').textContent = text; $('status').classList.toggle('error', error) }
function add(cls, who, text) {
  const empty = $('log').querySelector('.empty'); if (empty) empty.remove()
  const li = document.createElement('li'); li.className = cls
  if (who) { const w = document.createElement('span'); w.className = 'who'; w.textContent = who; li.append(w) }
  li.append(document.createTextNode(text)); $('log').append(li); li.scrollIntoView({ block: 'nearest' })
  return li
}
function chips(list) {
  $('chips').replaceChildren(...list.filter((s) => SIGNS[s]).map((s) => {
    const c = document.createElement('span'); c.className = `chip${DECISIVE.has(s) ? ' decisive' : ''}${fromModel.has(s) ? ' ai' : ''}`
    c.textContent = SIGNS[s]; c.title = fromModel.has(s) ? 'Heard by the language model' : 'Heard by the keyword rules'; return c
  }))
}
const readable = (text) => text.replace(/\[number\]/g, '[number removed]').replace(/\[secret\]/g, '[removed]').replace(/\[email\]/g, '[email removed]').replace(/\[iban\]/g, '[account removed]')

function onEvent(e) {
  if (e.type === 'caller') { add('caller', 'You', readable(e.text)); for (const s of e.fromModel ?? []) fromModel.add(s); chips(e.signals ?? []) }
  if (e.type === 'interrupt') { const last = [...$('log').querySelectorAll('.agent')].at(-1); if (last) last.classList.add('interrupted'); add('note', '', 'You interrupted: it stopped talking and listened.') }
  if (e.type === 'agent') {
    add('agent', 'Second Opinion', e.text)
    if (typeof e.replyMs === 'number') { $('latency').hidden = false; $('latency').textContent = e.replyMs < 20 ? 'Answered at once' : `Answered in ${(e.replyMs / 1000).toFixed(2)} s` }
    if (e.verdict) { const v = $('verdict'); v.hidden = false; v.className = `verdict ${e.verdict}`; v.textContent = VERDICT[e.verdict] ?? e.verdict }
  }
  if (e.type === 'end') add('note', '', 'Second Opinion ended the call.')
}

function watch(callSid) {
  if (!/^CA[0-9a-f]{32}$/.test(callSid ?? '')) return
  live = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live?call=${callSid}`)
  live.onmessage = (m) => { try { onEvent(JSON.parse(m.data)) } catch { /* ignore a bad frame */ } }
}

function setLive(on) {
  $('dial').classList.toggle('on', on); $('dial-label').textContent = on ? 'Hang up' : 'Call Second Opinion'
  $('controls').hidden = !on; $('mute').setAttribute('aria-pressed', 'false'); $('mute').textContent = 'Mute'
  clearInterval(tick)
  if (on) { started = Date.now(); tick = setInterval(() => { const s = Math.floor((Date.now() - started) / 1000); status(`Connected ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}. Speak normally.`) }, 1000) }
}

function ended(text) { setLive(false); status(text); call = null; live?.close(); live = null; device?.destroy(); device = null }

async function dial() {
  if (call) { call.disconnect(); return }
  $('dial').disabled = true; status('Connecting...')
  try {
    const r = await fetch('/token', { method: 'POST' })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error ?? `The line is not available right now (${r.status}).`)
    device = new Twilio.Device(j.token, { codecPreferences: ['opus', 'pcmu'], closeProtection: true, logLevel: 'warn' })
    call = await device.connect()
    $('log').replaceChildren(); $('chips').replaceChildren(); $('verdict').hidden = true; $('latency').hidden = true; fromModel.clear()
    call.on('accept', () => { setLive(true); add('agent', 'Second Opinion', cfg.greeting ?? ''); watch(call.parameters?.CallSid) })
    call.on('disconnect', () => ended('Call ended. Thank you for checking.'))
    call.on('cancel', () => ended('Call cancelled.'))
    call.on('reject', () => ended('The call was not accepted.'))
    call.on('error', (e) => status(`Call problem: ${e.message ?? e}`, true))
  } catch (e) {
    status(e.name === 'NotAllowedError' ? 'Please allow the microphone to talk to Second Opinion.' : e.message, true)
    device?.destroy(); device = null; call = null
  } finally { $('dial').disabled = false }
}

$('dial').addEventListener('click', dial)
$('mute').addEventListener('click', () => { if (!call) return; const m = !call.isMuted(); call.mute(m); $('mute').setAttribute('aria-pressed', String(m)); $('mute').textContent = m ? 'Unmute' : 'Mute' })
for (const b of document.querySelectorAll('[data-digit]')) b.addEventListener('click', () => call?.sendDigits(b.dataset.digit))

fetch('/config').then((r) => r.json()).then((c) => {
  cfg = c
  if (c.phone) { $('phone').hidden = false; $('phone-link').textContent = c.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 ($1) $2-$3'); $('phone-link').href = `tel:${c.phone}` }
  if (!c.browserCalls) status('Browser calls are being switched on. Please check back soon.')
}).catch(() => {})

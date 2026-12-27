// Twilio request signatures (HMAC-SHA1, https://www.twilio.com/docs/usage/webhooks/webhooks-security) and TwiML.
const enc = new TextEncoder()

async function hmac(algo, key, data) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: algo }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)))
}

export async function signatureFor(authToken, url, params = {}) {
  const entries = params instanceof URLSearchParams ? [...params] : Object.entries(params)
  const data = url + entries.sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)).map(([k, v]) => k + v).join('')
  return btoa(String.fromCharCode(...await hmac('SHA-1', authToken, data)))
}

export async function validSignature(authToken, signature, url, params) {
  if (!authToken || !signature) return false
  const expected = await signatureFor(authToken, url, params)
  if (expected.length !== signature.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  return diff === 0
}

export async function hashCaller(salt, from) {
  return [...await hmac('SHA-256', salt, String(from))].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const escapeXml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c])

const XML = '<?xml version="1.0" encoding="UTF-8"?>'
const HINTS = 'gift card,verification code,one-time code,PIN,Zelle,Western Union,MoneyGram,AnyDesk,TeamViewer,bitcoin,crypto ATM,IRS,Social Security,Medicare,grandson,granddaughter,bail,customs fee,safe account'

const MODES = {
  // The greeting says "press one": words do not cut it off, and keys and words count while it is still spoken (Twilio's default drops both).
  door: { welcomeGreetingInterruptible: 'dtmf', reportInputDuringAgentSpeech: 'any' },
  // Two people and one line: Deepgram Flux sends the transcript word by word, the line hears while it speaks, nobody talks it down.
  join: { transcriptionProvider: 'Deepgram', speechModel: 'flux', partialPrompts: 'true', reportInputDuringAgentSpeech: 'any', interruptible: 'none', welcomeGreetingInterruptible: 'none', turnDetection: 'false' },
}

export function connectTwiml({ wsUrl, actionUrl, greeting, mode }) {
  const attrs = {
    url: wsUrl, ...(greeting ? { welcomeGreeting: greeting } : {}), welcomeGreetingInterruptible: 'speech', language: 'en-US',
    interruptible: 'speech', ignoreBackchannel: 'true', echoPromptFiltering: 'true', turnDetection: 'true',
    // Twilio's defaults kept on purpose: eotThreshold 0.7 + speechTimeout 1200 cut "Hi. My grandson just called me
    // crying." off from the rest of the story on a real call; a 2 s wait now and then is better than interrupting.
    dtmfDetection: 'true', applicationReconnect: 'true', hints: HINTS, ...MODES[mode],
  }
  const a = Object.entries(attrs).map(([k, v]) => `${k}="${escapeXml(v)}"`).join(' ')
  return `${XML}<Response><Connect action="${escapeXml(actionUrl)}"><ConversationRelay ${a}/></Connect></Response>`
}

// What Twilio puts into From when the caller hides the number: a word, or the word typed on a phone keypad (ANONYMOUS, RESTRICTED, BLOCKED, UNKNOWN, UNAVAILABLE).
export const isWithheld = (from) => !/^\+\d{7,15}$/.test(from) || /^\+(?:266696687|7378742833|2562533|8656696|86282452253)$/.test(from)

export const sayHangupTwiml = (text) => `${XML}<Response><Say>${escapeXml(text)}</Say><Hangup/></Response>`
export const hangupTwiml = () => `${XML}<Response><Hangup/></Response>`

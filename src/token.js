// Twilio Access Token (a JWT signed with an API key secret) for the Voice JavaScript SDK: it lets one browser
// place outgoing calls to our TwiML App, and nothing else. Format: https://www.twilio.com/docs/iam/access-tokens
const b64url = (data) => btoa(typeof data === 'string' ? data : String.fromCharCode(...data)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

export async function voiceToken({ accountSid, keySid, keySecret, appSid, identity, ttl = 600, now = Date.now() }) {
  const iat = Math.floor(now / 1000)
  const header = { typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' }
  const payload = { jti: `${keySid}-${iat}`, iss: keySid, sub: accountSid, iat, exp: iat + ttl, grants: { identity, voice: { outgoing: { application_sid: appSid } } } }
  const body = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(keySecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `${body}.${b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))))}`
}

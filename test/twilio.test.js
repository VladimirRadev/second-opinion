import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signatureFor, validSignature, connectTwiml, sayHangupTwiml, hashCaller } from '../src/twilio.js'

// Vectors from Twilio's request-validation examples (auth token 12345).
const url = 'https://mycompany.com/myapp.php?foo=1&bar=2'
const params = (caller) => ({ CallSid: 'CA1234567890ABCDE', Caller: caller, Digits: '1234', From: caller, To: '+18005551212' })

test('signature matches Twilio\'s published examples', async () => {
  assert.equal(await signatureFor('12345', url, params('+14158675309')), 'RSOYDt4T1cUTdK1PDd93/VVr8B8=')
  assert.equal(await signatureFor('12345', url, params('+12349013030')), '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')
})

test('validSignature accepts the right one and rejects wrong, missing or other-URL signatures', async () => {
  const p = params('+14158675309')
  assert.equal(await validSignature('12345', 'RSOYDt4T1cUTdK1PDd93/VVr8B8=', url, p), true)
  assert.equal(await validSignature('12345', 'RSOYDt4T1cUTdK1PDd93/VVr8B9=', url, p), false)
  assert.equal(await validSignature('12345', null, url, p), false)
  assert.equal(await validSignature('12345', 'RSOYDt4T1cUTdK1PDd93/VVr8B8=', `${url}&x=1`, p), false)
  assert.equal(await validSignature('', 'RSOYDt4T1cUTdK1PDd93/VVr8B8=', url, p), false)
})

test('connect TwiML points ConversationRelay at our WebSocket with interruption settings, XML-escaped', () => {
  const xml = connectTwiml({ wsUrl: 'wss://x.example/relay?call=CA1&a=b', actionUrl: 'https://x.example/twilio/connect-action', greeting: 'Hi & "welcome"' })
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/)
  assert.match(xml, /<Connect action="https:\/\/x.example\/twilio\/connect-action">/)
  assert.match(xml, /url="wss:\/\/x.example\/relay\?call=CA1&amp;a=b"/)
  assert.match(xml, /welcomeGreeting="Hi &amp; &quot;welcome&quot;"/)
  for (const attr of ['interruptible="speech"', 'welcomeGreetingInterruptible="speech"', 'ignoreBackchannel="true"', 'dtmfDetection="true"', 'applicationReconnect="true"']) assert.ok(xml.includes(attr), attr)
  assert.match(xml, /hints="[^"]*gift card/)
})

test('say-and-hang-up TwiML for a paused line', () => {
  assert.equal(sayHangupTwiml('Sorry <now>'), '<?xml version="1.0" encoding="UTF-8"?><Response><Say>Sorry &lt;now&gt;</Say><Hangup/></Response>')
})

test('caller hash is stable, salted and short; the number itself never appears', async () => {
  const a = await hashCaller('salt-1', '+14155550100')
  assert.equal(a, await hashCaller('salt-1', '+14155550100'))
  assert.notEqual(a, await hashCaller('salt-2', '+14155550100'))
  assert.match(a, /^[0-9a-f]{16}$/)
})

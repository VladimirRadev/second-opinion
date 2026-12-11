import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { voiceToken } from '../src/token.js'

test('voice access token: Twilio header, outgoing grant to the TwiML App only, valid HS256 signature', async () => {
  const t = await voiceToken({ accountSid: 'AC1', keySid: 'SK1', keySecret: 'secret', appSid: 'AP1', identity: 'web-abc', ttl: 600, now: 1_700_000_000_000 })
  const [h, p, s] = t.split('.')
  const dec = (x) => JSON.parse(Buffer.from(x, 'base64url').toString())
  assert.deepEqual(dec(h), { typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' })
  assert.deepEqual(dec(p), { jti: 'SK1-1700000000', iss: 'SK1', sub: 'AC1', iat: 1700000000, exp: 1700000600, grants: { identity: 'web-abc', voice: { outgoing: { application_sid: 'AP1' } } } })
  assert.equal(s, createHmac('sha256', 'secret').update(`${h}.${p}`).digest('base64url'))
})

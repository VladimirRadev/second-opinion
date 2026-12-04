import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redact, hasSensitive } from '../src/redact.js'

test('digit runs of 4 or more become [number], with spaces, dashes and dots', () => {
  assert.equal(redact('the code was 482913'), 'the code was [number]')
  assert.equal(redact('it is 4 8 2 9'), 'it is [number]')
  assert.equal(redact('card 4111-1111-1111-1111 ok'), 'card [number] ok')
  assert.equal(redact('call +1 (415) 555-0100 now'), 'call [number] now')
})

test('short numbers and money amounts stay (they help the verdict)', () => {
  assert.equal(redact('he wanted $2000 in gift cards'), 'he wanted $2000 in gift cards')
  assert.equal(redact('pay 1500 dollars today'), 'pay 1500 dollars today')
  assert.equal(redact('a 3 dollar fee at 10:30'), 'a 3 dollar fee at 10:30')
})

test('four or more spoken digits become [number]', () => {
  assert.equal(redact('it was four eight two nine one'), 'it was [number]')
  assert.equal(redact('Oh, five five, five, one two.'), 'Oh, [number].')
  assert.equal(redact('one or two calls'), 'one or two calls')
})

test('e-mail addresses, IBANs and values after password or PIN are removed', () => {
  assert.equal(redact('mail me at jane.doe@example.com'), 'mail me at [email]')
  assert.equal(redact('send to DE89 3704 0044 0532 0130 00 please'), 'send to [iban] please')
  assert.equal(redact('my password is Fluffy!cat'), 'my password is [secret]')
  assert.equal(redact('the PIN: 77x1'), 'the PIN: [secret]')
})

test('hasSensitive is true only when something was removed', () => {
  assert.equal(hasSensitive('they asked for the code'), false)
  assert.equal(hasSensitive('the code is 1 2 3 4'), true)
  assert.equal(hasSensitive('he wanted $2000'), false)
})

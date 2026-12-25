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

test('review 10: codes in the ways people really say them', () => {
  for (const t of ["It's 482, 159.", "It's four eight two, one five nine.", "It's four eight two. One five nine.", 'It is forty-eight, twenty-one, fifty-nine.', 'Four eight two, uh, one five nine.',
    'It says double four, eight, two one.', 'Its G-482159.', 'It says 48 21 59.', '4 8 2, 1 5 9', 'four, eight, two... one, five, nine', '482-159', 'it is 482,159', 'four eight two. yes. one five nine.', 'four hundred eighty two, one fifty nine',
    'The three numbers on the back are 412.', 'The numbers on the back are four one two.', 'The security code is four one two.', 'You paid $20. The code is 482 159.', 'You owe 482, 159. Nine hundred dollars.', 'It is four eight two one five nine dollars',
    'Okay, it says four eight two.', 'It says 482.', 'The first three are 4, 8, 2.'])
    assert.doesNotMatch(redact(t), /4\s?8|159|21|41|\b(?:four|eight|five nine|forty|fifty)\b/i, `${t} -> ${redact(t)}`)
})

test('review 10: passwords, also without "is" right after the word, up to the end of the value', () => {
  for (const t of ['My password is Fluffy twenty two.', 'The password they sent is bluebird', "My password's bluebird.", 'My password, Fluffy22, you know', 'The password for the bank was Bluebird forty one.'])
    assert.doesNotMatch(redact(t), /fluffy|bluebird|twenty|forty|22/i, `${t} -> ${redact(t)}`)
  for (const t of ['We will never ask you for your PIN or your password.', 'You choose a new password when you turn it on.', 'I forgot my password again.']) assert.equal(redact(t), t)
})

test('review 10: money, times, years, dates and short counts stay readable', () => {
  for (const t of ['pay $1,500 today', 'that is 1,500 dollars', 'nine hundred dollars', 'fifteen hundred dollars', 'the appointment is at ten thirty', 'between two and four', 'in 2 or 3 days', 'one of the two', 'twenty twenty five', 'the last four digits', 'a six digit code', 'press one', '482 people', 'room 12, 3rd floor'])
    assert.equal(redact(t), t)
})

// Removes secrets from caller speech before it is logged, sent to the model, or spoken back.
// Money amounts ("$2000", "1500 dollars") are kept: they matter for the verdict and identify no one.
// shortcut: it knows the usual ways to say a code, not every one; a code told in a sentence ("a four, then your age") gets through.

const UNIT = 'zero|oh|one|two|three|four|five|six|seven|eight|nine'
const TEEN = 'ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen'
const TENS = 'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety'
const NUMBER = `\\d+|\\b(?:${UNIT}|${TEEN}|${TENS}|hundred|double|triple)\\b`
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g
const MONEY = new RegExp(`\\$\\s?\\d[\\d,]*(?:\\.\\d+)?|(?:\\b\\d[\\d,]*(?:\\.\\d+)?|(?:${NUMBER})(?:[\\s-]+(?:${NUMBER}|thousand|and))*)(?=\\s*(?:dollars?|bucks|euros?|pounds?|usd|eur)\\b)`, 'gi')
// What people put between the digits of one code: punctuation, "uh", "yes", "and then".
const BETWEEN = /^(?:[\s,.;…()–-]|\b(?:uh|um|er|and|then|yes|yeah|okay|ok|dash)\b)*$/i
const SPELLED = new RegExp(`^(?:(?:${UNIT})[\\s-]+){2,}(?:${UNIT})$`, 'i') // "four eight two one dollars": digit by digit is a code, not an amount
// Words after which three digits are already (half of) a code.
const SHORT = /\b(?:it says|code (?:is|was)|(?:numbers?|digits) (?:is|are)|on the back|back of (?:the|your|my)(?: \w+)? card|cvv|cvc|security code|three[- ]digit)\b[^\d]{0,40}$/i
const SECRET = /\b(password|passcode|pin|cvv|cvc|security code)\b/
// "my password is X", "the password they sent is X", "PIN: X": the value, and the numbers that belong to it.
const CUE = new RegExp(`${SECRET.source}((?:\\s+(?!is\\b|was\\b)[\\w']+){0,5}?(?:\\s+(?:is|was)\\b\\s*:?|['’]s\\b|\\s*:)\\s*)([^\\s[]\\S*?(?:[\\s-]+(?:${NUMBER}|dash|underscore)(?![\\w']))*)(?=[.,;!?]*(?:\\s|$))`, 'gi')
const WITH_DIGITS = new RegExp(`${SECRET.source}([\\s,]+)(?=\\S*\\d)(\\S+?)(?=[.,;!?]*(?:\\s|$))`, 'gi')

const SINGLE = new RegExp(`^(?:\\d|${UNIT})$`, 'i')
// A [number] from the turn before goes on: "four eight two one. Five nine."
const digits = (word) => word === '[number]' ? 4 : /\d/.test(word) ? word.length : new RegExp(`^(?:${TEEN}|triple)$`, 'i').test(word) ? 2 : /^hundred$/i.test(word) ? 0 : 1

function numbers(text) {
  const found = [...text.matchAll(new RegExp(`\\[number\\]|${NUMBER}`, 'gi'))], runs = []
  for (const m of found) {
    const run = runs.at(-1), end = m.index + m[0].length
    if (run && BETWEEN.test(text.slice(run.end, m.index))) { run.end = end; run.n += digits(m[0]); run.single += SINGLE.test(m[0]) }
    else if (!/^oh$/i.test(m[0])) runs.push({ start: m.index, end, n: digits(m[0]), single: +SINGLE.test(m[0]) }) // "Oh, five five" starts at the five
  }
  let out = '', at = 0
  for (const r of runs) {
    if (r.n < 4 && !(r.n === 3 && (r.single === 3 || SHORT.test(text.slice(0, r.start))))) continue // "four eight two" is half of a code, "482 people" is not
    const plus = /\+?\(?$/.exec(text.slice(at, r.start))[0].length // "+1 (415) ..."
    out += `${text.slice(at, r.start - plus)}[number]`; at = r.end
  }
  return out + text.slice(at)
}

export function redact(text) {
  const t = String(text ?? '')
    .replace(EMAIL, '[email]')
    .replace(IBAN, '[iban]')
    .replace(CUE, (_, cue, sep) => `${cue}${sep}[secret]`)
    .replace(WITH_DIGITS, (_, cue, sep) => `${cue}${sep}[secret]`)
  // Everything between two amounts of money is searched for numbers; the amounts stay.
  let out = '', at = 0
  for (const m of t.matchAll(MONEY)) if (!SPELLED.test(m[0])) { out += numbers(t.slice(at, m.index)) + m[0]; at = m.index + m[0].length }
  return out + numbers(t.slice(at))
}

export const hasSensitive = (text) => redact(text) !== String(text ?? '')

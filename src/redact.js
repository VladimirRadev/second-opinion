// Removes secrets from caller speech before it is logged, sent to the model, or spoken back.
// Money amounts ("$2000", "1500 dollars") are kept: they matter for the verdict and identify no one.

const DIGIT = 'zero|one|two|three|four|five|six|seven|eight|nine'
const SPOKEN_RUN = new RegExp(`\\b(?:${DIGIT})\\b(?:[\\s,-]+(?:${DIGIT}|oh)\\b){3,}`, 'gi')
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g
const DIGIT_RUN = /\+?\(?\d[\d\s().-]*\d/g
const CURRENCY_AFTER = /^\s*(?:dollars?|bucks|euros?|pounds?|usd|eur)\b/i
const SECRET_CUE = /\b(password|passcode|pin|cvv|cvc|security code)(\s+(?:is|was)\s*:?\s*|\s*:\s*)([^\s[]\S*)/gi

export function redact(text) {
  return String(text ?? '')
    .replace(EMAIL, '[email]')
    .replace(IBAN, '[iban]')
    .replace(DIGIT_RUN, (run, offset, all) => {
      if ((run.match(/\d/g) ?? []).length < 4) return run
      if (all[offset - 1] === '$' || CURRENCY_AFTER.test(all.slice(offset + run.length))) return run
      return '[number]'
    })
    .replace(SPOKEN_RUN, '[number]')
    .replace(SECRET_CUE, (_, cue, sep) => `${cue}${sep}[secret]`)
}

export const hasSensitive = (text) => redact(text) !== String(text ?? '')

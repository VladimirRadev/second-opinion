#!/usr/bin/env node
// Text-only check of the join rules on transcripts: words arrive one after the other, WITHOUT speaker names.
// Usage: node bench/join/text-eval.mjs <scripts.json | published.csv> [show|blind]
//   published.csv: BothBosu/multi-agent-scam-conversation or BothBosu/scam-dialogue (Hugging Face, Apache-2.0, not in this repo)
import { readFileSync } from 'node:fs'
import { Listener } from '../../src/join.js'

export function csv(text) {
  const rows = []; let row = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c } else if (c === '"') q = true
    else if (c === ',') { row.push(cell); cell = '' } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = '' } else if (c !== '\r') cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const [head, ...body] = rows
  return body.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])))
}

const [file, mode = 'show'] = process.argv.slice(2)
const calls = file.endsWith('.json')
  ? JSON.parse(readFileSync(file, 'utf8')).map((c) => ({ id: c.id, kind: c.kind, type: c.kind, turns: c.lines.map((l) => l.text), ask: c.lines.findIndex((l) => l.ask), comply: c.lines.findIndex((l) => l.comply) }))
  : csv(readFileSync(file, 'utf8')).map((r, i) => ({ id: i, kind: (r.labels ?? r.label) === '1' ? 'scam' : 'harmless', type: r.type, turns: r.dialogue.split(/\s*(?:Innocent|Suspect|caller|receiver):\s*/i).filter(Boolean) }))

const stats = {}
for (const c of calls) {
  const l = new Listener(); let hit = null
  c.turns.forEach((t, n) => {
    if (hit) return
    const words = t.split(/\s+/)
    for (let i = 1; i <= words.length && !hit; i = i < words.length ? Math.min(i + 2, words.length) : i + 1) { const r = l.hear(words.slice(0, i).join(' '), i === words.length); if (r) hit = { ...r, line: n, at: words.slice(0, i).slice(-14).join(' ') } }
  })
  const s = (stats[`${c.kind}/${c.type}`] ??= { calls: 0, spoke: 0, kinds: {} })
  s.calls++; if (hit) { s.spoke++; s.kinds[hit.kind] = (s.kinds[hit.kind] ?? 0) + 1 }
  if (mode === 'show' && c.kind === 'harmless' && hit) console.log(`FALSE ${c.id} ${c.type} [${hit.kind}] ...${hit.at}`)
  if (mode === 'show' && c.kind === 'scam' && !hit && file.endsWith('.json')) console.log(`MISS ${c.id}`)
  if (mode === 'miss' && c.kind === 'scam' && !hit) console.log(`MISS ${c.id} ${c.type}: ${c.turns.join(' | ').slice(0, 900)}\n`)
}
for (const [k, s] of Object.entries(stats)) console.log(k.padEnd(28), `spoke in ${s.spoke} of ${s.calls}`, JSON.stringify(s.kinds))

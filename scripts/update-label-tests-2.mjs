// Remaining call sites in palette-history.test.ts, plus the one assertion that pinned Chinese wording.
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'tests/palette-history.test.ts'
const original = readFileSync(FILE, 'utf8')

const pairs = [
  ["historyRow(visit('https://a.example/', 'a', 1)).detail", "historyRow(visit('https://a.example/', 'a', 1), t).detail"],
  [
    "historyRow(visit('https://a.example/', 'a', 7)).detail, 'a.example/ · 7 次')",
    "historyRow(visit('https://a.example/', 'a', 7), t).detail, 'a.example/ · palette.visitCount 7')"
  ],
  ["historyRow(visit('https://a.example/', 'a')).id", "historyRow(visit('https://a.example/', 'a'), t).id"],
  ["historyRow(visit('https://a.example/', 'renamed')).id", "historyRow(visit('https://a.example/', 'renamed'), t).id"],
  ['historyRows(visits, 3)', 'historyRows(visits, t, 3)'],
  ["historyRows([visit('https://a/', 'a')], 0)", "historyRows([visit('https://a/', 'a')], t, 0)"]
]

const missing = pairs.filter(([from]) => !original.includes(from)).map(([from]) => from.slice(0, 60))
if (missing.length > 0) {
  console.error('nothing written:\n  ' + missing.join('\n  '))
  process.exit(1)
}

let next = original
for (const [from, to] of pairs) next = next.split(from).join(to)
if (next === original) {
  console.error('no change')
  process.exit(1)
}
writeFileSync(FILE, next)
console.log('  updated the remaining call sites')

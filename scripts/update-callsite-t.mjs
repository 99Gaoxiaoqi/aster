// Update the three call sites to pass `t`. Anchors verified before writing.
import { readFileSync, writeFileSync } from 'node:fs'

const edits = [
  {
    file: 'src/renderer/src/adblock-settings.tsx',
    pairs: [["blockCountLabel(state.enabled, 'wired', state.blocked)", "blockCountLabel(state.enabled, 'wired', state.blocked, t)"]]
  },
  {
    file: 'src/renderer/src/command-palette.tsx',
    pairs: [
      ['historyRows(visits, HISTORY_ROWS)', 'historyRows(visits, t)'],
      ['{tabRowLabel(row.tab).title}', '{tabRowLabel(row.tab, t).title}'],
      ['{tabRowLabel(row.tab).detail}', '{tabRowLabel(row.tab, t).detail}']
    ]
  }
]

const problems = []
const originals = new Map()
for (const edit of edits) {
  const text = readFileSync(edit.file, 'utf8')
  originals.set(edit.file, text)
  for (const [from] of edit.pairs) if (!text.includes(from)) problems.push(`${edit.file}: ${from}`)
}
if (problems.length > 0) {
  console.error('nothing written:\n  ' + problems.join('\n  '))
  process.exit(1)
}
for (const edit of edits) {
  const text = originals.get(edit.file)
  let next = text
  for (const [from, to] of edit.pairs) next = next.split(from).join(to)
  if (next === text) {
    console.error(`${edit.file}: no change`)
    process.exit(1)
  }
  writeFileSync(edit.file, next)
  console.log('  updated ' + edit.file)
}

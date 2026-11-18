// Drop the pair whose anchor contains a nested template literal; that line is handled with the edit tool.
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'scripts/convert-defaultbrowser-i18n.mjs'
const source = readFileSync(file, 'utf8')
const marker = 'defaultBrowser.unknown'
const kept = source
  .split('\n')
  .filter((line) => !(line.includes('无法判断') && line.trim().startsWith('[')))
  .join('\n')

if (kept === source) {
  console.log('nothing to remove')
} else {
  writeFileSync(file, kept)
  console.log('removed the nested-template anchor line')
}
console.log('marker still referenced in catalog entries: ' + (kept.includes(marker) ? 'yes' : 'no'))

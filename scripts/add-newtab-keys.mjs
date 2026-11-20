// The three block headings the new-tab page asks for, in both catalogs.
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'src/renderer/src/messages.ts'
const original = readFileSync(FILE, 'utf8')

const zhLine = "  'theme.dark': '深色',\n"
const enLine = "  'theme.dark': 'Dark',\n"
if (!original.includes(zhLine) || !original.includes(enLine)) {
  console.error('anchors missing, nothing written')
  process.exit(1)
}

const zh = [
  "  'newtab.recent': '最近关闭',",
  "  'newtab.frequent': '常去的地方',",
  "  'newtab.starters': '从这里开始',"
].join('\n')

const en = [
  "  'newtab.recent': 'Recently closed',",
  "  'newtab.frequent': 'Frequently visited',",
  "  'newtab.starters': 'Start here',"
].join('\n')

const next = original.replace(zhLine, zh + '\n' + zhLine).replace(enLine, en + '\n' + enLine)
if (next === original) {
  console.error('no change')
  process.exit(1)
}
const added = (next.match(/'newtab\.(recent|frequent|starters)'/g) ?? []).length
if (added !== 6) {
  console.error('expected 6 newtab key lines, wrote ' + added + ' - refusing')
  process.exit(1)
}
writeFileSync(FILE, next)
console.log('  added 3 keys to both catalogs')

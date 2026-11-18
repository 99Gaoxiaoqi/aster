// The five keys the language picker asks for, in both catalogs.
//
// Anchored on the closing brace of each catalog, because `theme.dark` is its last entry and has no trailing
// comma - anchoring on the entry line and appending produced a missing comma the first time.
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'src/renderer/src/messages.ts'
const original = readFileSync(FILE, 'utf8')

const zhAnchor = "  'theme.dark': '深色'\n}"
const enAnchor = "  'theme.dark': 'Dark'\n}"
for (const anchor of [zhAnchor, enAnchor]) {
  if (!original.includes(anchor)) {
    console.error('anchor missing, nothing written: ' + JSON.stringify(anchor))
    process.exit(1)
  }
}

const zh = [
  "  'settings.language': '语言',",
  "  'settings.languageHint': '界面文字用哪种语言。跟随系统时由操作系统决定。',",
  "  'language.system': '跟随系统',",
  "  'language.zh': '中文',",
  "  'language.en': 'English',",
  "  'theme.dark': '深色'\n}"
].join('\n')

const en = [
  "  'settings.language': 'Language',",
  "  'settings.languageHint': 'Which language the interface uses. Following the system leaves it to the operating system.',",
  "  'language.system': 'Follow the system',",
  // Identical in both catalogs on purpose: someone looking for their own language should not have to read it
  // in a script they cannot read.
  "  'language.zh': '中文',",
  "  'language.en': 'English',",
  "  'theme.dark': 'Dark'\n}"
].join('\n')

const next = original.replace(zhAnchor, zh).replace(enAnchor, en)
if (next === original) {
  console.error('no change')
  process.exit(1)
}
const added = (next.match(/'(settings\.language(Hint)?|language\.(system|zh|en))'/g) ?? []).length
if (added !== 10) {
  console.error('expected 10 key lines, wrote ' + added + ' - refusing')
  process.exit(1)
}
writeFileSync(FILE, next)
console.log('  added 5 keys to both catalogs')

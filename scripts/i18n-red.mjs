// Red-then-green for the bare-Chinese gate: node scripts/i18n-red.mjs inject|restore
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'src/renderer/src/sidebar-toolbar.tsx'
const original = "aria-label={t('toolbar.label')}"
const injected = 'aria-label="侧栏工具栏"'

const mode = process.argv[2]
const source = readFileSync(file, 'utf8')

if (mode === 'inject') {
  if (!source.includes(original)) {
    console.error('FAILED: anchor not found, nothing injected')
    process.exit(1)
  }
  const next = source.replace(original, injected)
  if (next === source) {
    console.error('FAILED: replace changed nothing')
    process.exit(1)
  }
  writeFileSync(file, next)
  console.log('injected: one string went back to a literal')
} else if (mode === 'restore') {
  if (!source.includes(injected)) {
    console.error('FAILED: injection marker not found, already restored?')
    process.exit(1)
  }
  writeFileSync(file, source.replace(injected, original))
  console.log('restored')
} else {
  console.error('usage: node scripts/i18n-red.mjs inject|restore')
  process.exit(1)
}

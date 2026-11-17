// Red-then-green for site-search: `node scripts/site-search-red.mjs inject|restore`
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'src/main/site-search.ts'
const original = "    if (method !== '' && method !== 'get') continue"
const injected = '    // INJECTED: the POST guard is gone'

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
  console.log('injected: the POST guard was removed')
} else if (mode === 'restore') {
  if (!source.includes(injected)) {
    console.error('FAILED: injection marker not found, already restored?')
    process.exit(1)
  }
  writeFileSync(file, source.replace(injected, original))
  console.log('restored')
} else {
  console.error('usage: node scripts/site-search-red.mjs inject|restore')
  process.exit(1)
}

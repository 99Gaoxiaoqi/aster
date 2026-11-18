// Red-then-green for the cookie-value guard: node scripts/login-state-red.mjs inject|restore
// The injected bug is the one this module exists to prevent: a cookie value surviving redaction.
// Leaked through `name` rather than `domain`, because a value added to a cookie without a domain string
// would sit in the unreachable branch of a ternary - an injection that looks like a leak and never runs.
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'src/main/login-state.ts'
const original = '    out.push({\n      name,\n      domain,'
const injected = "    out.push({\n      name: name + String(cookie.value ?? ''),\n      domain,"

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
  console.log('injected: the cookie value is smuggled into the name field')
} else if (mode === 'restore') {
  if (!source.includes(injected)) {
    console.error('FAILED: injection marker not found, already restored?')
    process.exit(1)
  }
  writeFileSync(file, source.replace(injected, original))
  console.log('restored')
} else {
  console.error('usage: node scripts/login-state-red.mjs inject|restore')
  process.exit(1)
}

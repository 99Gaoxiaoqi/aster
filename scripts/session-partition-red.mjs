// Red-then-green for session-partition: node scripts/session-partition-red.mjs inject|restore
// The injected bug is the most damaging one in the file: a private partition that persists to disk.
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'src/main/session-partition.ts'
const original = "export const PRIVATE_PARTITION = 'aster-private'"
const injected = "export const PRIVATE_PARTITION = 'persist:aster-private'"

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
  console.log('injected: the private partition now persists to disk')
} else if (mode === 'restore') {
  if (!source.includes(injected)) {
    console.error('FAILED: injection marker not found, already restored?')
    process.exit(1)
  }
  writeFileSync(file, source.replace(injected, original))
  console.log('restored')
} else {
  console.error('usage: node scripts/session-partition-red.mjs inject|restore')
  process.exit(1)
}

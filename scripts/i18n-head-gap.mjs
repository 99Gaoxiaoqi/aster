// Compare the keys HEAD's converted files ask for against the keys HEAD's catalog defines.
// Both sides come from the commit, never from the working tree - that is the whole point.
import { readFileSync } from 'node:fs'

const cat = readFileSync(process.argv[3], 'utf8') // HEAD:src/renderer/src/messages.ts
const settings = readFileSync(process.argv[2], 'utf8') // HEAD:src/renderer/src/settings.tsx

const defined = new Set()
for (const m of cat.matchAll(/^\s*'([^']+)':/gm)) defined.add(m[1])
const asked = new Set()
for (const m of settings.matchAll(/\bt\('([^']+)'/g)) asked.add(m[1])

const missing = [...asked].filter((k) => !defined.has(k))
console.log('  keys settings.tsx asks for: ' + asked.size)
console.log('  keys the catalog defines:   ' + defined.size)
console.log('  asked but not defined:      ' + missing.length)
for (const k of missing) console.log('    ' + k)
// Guard against a scanner that silently matched nothing.
if (asked.size === 0 || defined.size === 0) {
  console.error('  scanner saw nothing on one side - result is not evidence')
  process.exit(2)
}

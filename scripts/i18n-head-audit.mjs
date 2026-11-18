// Audit a revision snapshot: which keys each converted file asks for, and which the catalog does not define.
//
// The scanner is NOT defined here. It is imported from scripts/lib/i18n-keys.ts, the same file the gate
// compiles. This script used to carry its own copy; the copy fell behind the gate within two hours and
// reported the phantom key `route.error.` out of a comment that documented the anti-pattern. One
// implementation, two consumers - the drift is now physically impossible rather than promised away.
import { readFileSync, existsSync } from 'node:fs'

import { keysInSource } from './lib/load-i18n-keys.mjs'

const dir = process.argv[2]
const cat = readFileSync(`${dir}/messages.ts`, 'utf8')
const gate = readFileSync(`${dir}/i18n-catalog.test.ts`, 'utf8')

const defined = new Set()
for (const m of cat.matchAll(/^\s*'([^']+)':/gm)) defined.add(m[1])
if (defined.size === 0) {
  console.error('  the catalog side matched nothing - not evidence')
  process.exit(2)
}

const listed = [...gate.matchAll(/file:\s*'([^']+)',\s*owner:/g)].map((m) => m[1])
let totalMissing = 0
let scanned = 0
for (const file of listed) {
  const base = file.split('/').pop()
  const path = `${dir}/files/${base}`
  if (!existsSync(path)) {
    console.log(`  ${base}: NOT IN SNAPSHOT`)
    continue
  }
  const asked = new Set(keysInSource(readFileSync(path, 'utf8')))
  const missing = [...asked].filter((k) => !defined.has(k))
  totalMissing += missing.length
  if (asked.size > 0) scanned += 1
  const mark = missing.length === 0 ? 'ok  ' : 'MISS'
  console.log(`  ${mark} ${base.padEnd(32)} asks ${String(asked.size).padStart(3)}  missing ${missing.length}`)
  for (const k of missing.slice(0, 4)) console.log(`         ${k}${missing.length > 4 ? ' (+' + (missing.length - 4) + ' more)' : ''}`)
}
// A run that read no files with keys proves nothing, however clean it looks.
if (scanned === 0) {
  console.error('  no file in the snapshot asked for any key - the scanner or the snapshot is wrong')
  process.exit(2)
}
console.log(`  total missing: ${totalMissing}`)

// Every file in HEAD's CONVERTED list, checked against HEAD's catalog. Both sides from the commit.
import { readFileSync, existsSync } from 'node:fs'

const dir = process.argv[2] // extracted HEAD snapshot: <dir>/messages.ts, <dir>/i18n-catalog.test.ts, <dir>/files/*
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
for (const file of listed) {
  const base = file.split('/').pop()
  const path = `${dir}/files/${base}`
  if (!existsSync(path)) {
    console.log(`  ${base}: NOT IN SNAPSHOT`)
    continue
  }
  const src = readFileSync(path, 'utf8')
  const asked = new Set()
  for (const m of src.matchAll(/\bt\('([^']+)'/g)) asked.add(m[1])
  const missing = [...asked].filter((k) => !defined.has(k))
  totalMissing += missing.length
  const mark = missing.length === 0 ? 'ok  ' : 'MISS'
  console.log(`  ${mark} ${base.padEnd(32)} asks ${String(asked.size).padStart(3)}  missing ${missing.length}`)
  for (const k of missing.slice(0, 4)) console.log(`         ${k}${missing.length > 4 ? ' (+' + (missing.length - 4) + ' more)' : ''}`)
}
console.log(`  total missing: ${totalMissing}`)

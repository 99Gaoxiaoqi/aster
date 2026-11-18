// Red-prove the scanner self-test: put the old (buggy) extraction back, expect the new test to fail, restore.
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const FILE = 'tests/i18n-catalog.test.ts'
const original = readFileSync(FILE, 'utf8')

const buggy = original
  .replace(
    "const code = stripComments(source)",
    "const code = source // RED-PROVE: comments counted as usage"
  )
  .replace(
    "for (const match of code.matchAll(/\\bt\\(\\s*'([^']+)'\\s*[),]/g)) keys.push(match[1] ?? '')",
    "for (const match of code.matchAll(/\\bt\\(\\s*'([^']+)'/g)) keys.push(match[1] ?? '')"
  )

if (buggy === original) {
  console.error('nothing patched - the red-proof would prove nothing')
  process.exit(1)
}

writeFileSync(FILE, buggy)
let failed = false
let tail = ''
try {
  execFileSync('cmd', ['/c', 'npm test'], { stdio: 'pipe', encoding: 'utf8' })
} catch (error) {
  failed = true
  tail = String(error.stdout ?? '')
}
writeFileSync(FILE, original)

const restored = readFileSync(FILE, 'utf8') === original
console.log('  injected buggy extraction: ' + (failed ? 'test went RED (expected)' : 'STILL GREEN - the self-test proves nothing'))
const line = tail.split(/\r?\n/).find((l) => l.includes('scanner counts code'))
if (line) console.log('  ' + line.trim())
console.log('  file restored byte-identical: ' + restored)
if (!failed || !restored) process.exit(1)

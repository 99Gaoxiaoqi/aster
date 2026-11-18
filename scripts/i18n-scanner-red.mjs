// Red-prove the scanner without ever breaking the shared working tree.
//
// The first version patched scripts/lib/i18n-keys.mts in place and ran `npm test` there. It worked, and it
// made every other lane's run during that window red - Cindy read `not ok 353/354` from a tree that was
// broken on purpose for forty seconds. A proof that damages the thing everyone else is measuring is not a
// proof anyone asked for, so this version builds a sandbox copy, injects there, and deletes the sandbox.
//
// The sandbox is a copy of the working tree (not `git archive HEAD`), because the module under test may be
// uncommitted - which it was when this was written.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const ROOT = process.cwd()
const FILE = 'scripts/lib/i18n-keys.mts'
const SKIP = new Set(['node_modules', '.git', '.test-dist', 'dist', 'out'])

const sandbox = mkdtempSync(path.join(tmpdir(), 'i18n-red-'))
console.log('  sandbox: ' + sandbox)

cpSync(ROOT, sandbox, {
  recursive: true,
  filter: (src) => {
    const name = path.basename(src)
    if (SKIP.has(name)) return false
    return true
  }
})
// node_modules is owned by the toolchain, not by the code under test: link it rather than copy 200 MB.
symlinkSync(path.join(ROOT, 'node_modules'), path.join(sandbox, 'node_modules'), 'junction')

const target = path.join(sandbox, FILE)
const original = readFileSync(target, 'utf8')
const buggy = original
  .replace('const code = stripComments(source)', 'const code = source // RED-PROVE: comments counted as usage')
  .replace(
    "for (const match of code.matchAll(/\\bt\\(\\s*'([^']+)'\\s*[),]/g)) keys.push(match[1] ?? '')",
    "for (const match of code.matchAll(/\\bt\\(\\s*'([^']+)'/g)) keys.push(match[1] ?? '')"
  )

if (buggy === original) {
  rmSync(sandbox, { recursive: true, force: true })
  console.error('  nothing patched - the red-proof would prove nothing')
  process.exit(1)
}

writeFileSync(target, buggy)
const run = spawnSync('cmd', ['/c', 'npm test'], { cwd: sandbox, encoding: 'utf8' })
const failed = run.status !== 0
const tail = String(run.stdout ?? '')

rmSync(sandbox, { recursive: true, force: true })

console.log('  injected into the sandbox: ' + (failed ? 'test went RED (expected)' : 'STILL GREEN - the self-test proves nothing'))
const line = tail.split(/\r?\n/).find((l) => l.includes('scanner counts code'))
if (line) console.log('  ' + line.trim())
console.log('  sandbox removed: ' + !existsSync(sandbox))
console.log('  shared tree never modified: ' + (readFileSync(path.join(ROOT, FILE), 'utf8') === original))
if (!failed) process.exit(1)

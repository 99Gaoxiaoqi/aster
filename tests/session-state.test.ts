import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { session } from '../src/agent/session-state'

/**
 * `session` is the first object in this repository that holds shared mutable state and can be imported
 * from anywhere. The readings that justified creating it (one importer, one owner, same array identity)
 * were all taken by hand while the slice was being written, and a hand reading is not a guard: it is gone
 * by the next morning, and the next slice copies the template without the discipline.
 *
 * So these three assertions are the template's guard rails, and they are deliberately source-text level.
 *
 *   ① one importer    because a second importer is a second writer, and no behavioural test would notice
 *   ② one owner       the field is declared in the shell exactly once, and nowhere else
 *   ③ identity        writing through the object keeps the array it was given, rather than a copy -
 *                     the failure this catches is a future design change from a plain property to a
 *                     getter/setter pair, which would silently split the array in two
 *
 * What this file cannot see: whether the code that reads `session.wireHistory` reads the same object
 * somebody else writes. That is the compiler's job, and it does it - the declaration left `index.ts`, so
 * a bare `wireHistory` there no longer resolves.
 */

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (full.endsWith('.ts') || full.endsWith('.tsx')) out.push(full)
  }
  return out
}

const sources = walk(path.join(ROOT, 'src')).map((file) => ({
  file: path.relative(ROOT, file).replace(/\\/g, '/'),
  text: readFileSync(file, 'utf8')
}))

const index = (() => {
  const found = sources.find((entry) => entry.file === 'src/agent/index.ts')
  assert.ok(found !== undefined, 'src/agent/index.ts must exist')
  return found.text
})()

const shell = (() => {
  const found = sources.find((entry) => entry.file === 'src/agent/session-state.ts')
  assert.ok(found !== undefined, 'src/agent/session-state.ts must exist')
  return found.text
})()

test('① the shell has exactly one importer, and it is index.ts', () => {
  const importers = sources.filter((entry) => /from\s+['"][^'"]*session-state['"]/.test(entry.text))
  assert.deepEqual(
    importers.map((entry) => entry.file),
    ['src/agent/index.ts'],
    'a second importer is a second writer: pin it here rather than discovering it later'
  )
})

test('② the field is declared once, in the shell, and no longer in index.ts', () => {
  const declarations = sources.flatMap((entry) =>
    entry.text
      .split('\n')
      .map((line, at) => ({ line, at: at + 1, file: entry.file }))
      .filter((row) => /^\s*(export\s+)?(let|const|var)\s+wireHistory\b/.test(row.line))
  )
  assert.deepEqual(
    declarations.map((row) => `${row.file}:${row.at}`),
    [],
    'the field is a property of the shell now; a `let` anywhere else is a second ledger'
  )
  const properties = shell.split('\n').filter((line) => /^\s*wireHistory:\s*\[/.test(line))
  assert.equal(properties.length, 1, `expected one property initialiser in the shell, found ${properties.length}`)
  assert.match(index, /session\.wireHistory/, 'index.ts must reach the field through the shell')
})

test('③ writing through the shell keeps the array identity it was given', () => {
  const before = session.wireHistory
  assert.ok(Array.isArray(before), 'the field starts as an array')
  const marker = { role: 'user', content: 'identity probe' } as unknown as (typeof before)[number]
  session.wireHistory.push(marker)
  assert.equal(session.wireHistory, before, 'a setter that copied the array would fail here, and only here')
  assert.equal(session.wireHistory.at(-1), marker)
  session.wireHistory.pop()
  assert.equal(session.wireHistory.length, before.length - 1 + 1, 'the probe is removed again')
})

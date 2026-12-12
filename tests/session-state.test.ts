import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { session } from '../src/agent/session-state'

/**
 * `session` is the first object in this repository that holds shared mutable state and can be imported
 * from anywhere. The readings that justified creating it (one importer, one owner, same array identity)
 * were all taken by hand while the first slice was being written, and a hand reading is not a guard: it is
 * gone by the next morning, and the next slice copies the template without the discipline.
 *
 * So these are the template's guard rails, deliberately source-text and reference level.
 *
 *   ① one importer    because a second importer is a second writer, and no behavioural test notices
 *   ② one owner       each field lives in the shell exactly once and nowhere else as a `let`
 *   ③ identity        writing through the object keeps the array it was given, and reading it back
 *                     returns that array. Two different failures hide here, measured separately:
 *                       - a getter that returns a copy: `push` lands on a throwaway array
 *                       - a setter that drops what was pushed: the value read back is not what was put in
 *                     A setter that copies on write is *not* caught by the first assertion (reading twice
 *                     returns the same internal array); it shows up in the third, where the pushed value
 *                     is missing from what was read.
 *
 * What this file cannot see: whether code that reads `session.x` reads the same object somebody else
 * writes. That is the compiler's job and it does it - the declarations left `index.ts`, so a bare
 * `transcript` or `wireHistory` there no longer resolves.
 */

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const FIELDS = ['wireHistory', 'transcript'] as const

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

const read = (relative: string): string => {
  const found = sources.find((entry) => entry.file === relative)
  assert.ok(found !== undefined, `${relative} must exist`)
  return found.text
}

const index = read('src/agent/index.ts')
const shell = read('src/agent/session-state.ts')

test('① the shell has exactly one importer, and it is index.ts', () => {
  const importers = sources.filter((entry) => /from\s+['"][^'"]*session-state['"]/.test(entry.text))
  assert.deepEqual(
    importers.map((entry) => entry.file),
    ['src/agent/index.ts'],
    'a second importer is a second writer: pin it here rather than discovering it later'
  )
})

test('② every field is declared once, in the shell, and no longer as a let in index.ts', () => {
  for (const field of FIELDS) {
    const declarations = sources.flatMap((entry) =>
      entry.text
        .split('\n')
        .map((line, at) => ({ line, at: at + 1, file: entry.file }))
        .filter((row) => new RegExp(`^\\s*(export\\s+)?(let|const|var)\\s+${field}\\b`).test(row.line))
    )
    assert.deepEqual(
      declarations.map((row) => `${row.file}:${row.at}`),
      [],
      `${field} is a property of the shell now; a let anywhere else is a second ledger`
    )
    const properties = shell.split('\n').filter((line) => new RegExp(`^\\s*${field}:\\s*\\[`).test(line))
    assert.equal(properties.length, 1, `${field}: expected one property initialiser in the shell, found ${properties.length}`)
    assert.match(index, new RegExp(`session\\.${field}`), `index.ts must reach ${field} through the shell`)
  }
})

test('③ writing through the shell keeps the array identity it was given', () => {
  for (const field of FIELDS) {
    const before = session[field] as unknown[]
    assert.ok(Array.isArray(before), `${field} starts as an array`)
    const marker = { role: 'user', content: `identity probe ${field}` } as unknown as (typeof before)[number]
    ;(session[field] as unknown[]).push(marker)
    // A getter returning a copy fails here: the array read back is not the one pushed to.
    assert.equal(session[field] as unknown[], before, `${field}: reading must return the same array, not a copy`)
    // A setter that drops the write fails here: the value pushed is not present afterwards.
    assert.equal((session[field] as unknown[]).at(-1), marker, `${field}: the value pushed must survive the round trip`)
    ;(session[field] as unknown[]).pop()
    assert.equal((session[field] as unknown[]).length, before.length, `${field}: the probe is removed again`)
  }
})

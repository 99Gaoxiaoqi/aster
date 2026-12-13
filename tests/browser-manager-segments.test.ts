import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const DOC = 'docs/browser-manager-segments.md'
const SEGMENTS = '419-431,419-556,557-797,798-1090,1091-1240,1241-1350,1351-1499,1500-1999,2000-2499,2500-2999,3000-3499,3500-3646'
const run = (args: string[], cwd = ROOT) =>
  spawnSync(process.execPath, ['scripts/segments.mjs', ...args], { cwd, encoding: 'utf8' })

// The document exists so that the segmentation table can be read without running anything. The reason it
// is generated rather than written is the same one `#118` gives for the map of `src/main`: a hand-written
// table of measurements goes stale in silence, and a stale table is worse than none because the next
// reader believes a structure that no longer holds.
test('the segments document is what the generator writes', () => {
  const r = run(['src/main/browser-manager.ts', '--segments', SEGMENTS, '--doc', DOC, '--check'])
  assert.equal(r.status, 0, `${DOC} is out of date:\n${r.stdout}${r.stderr}`)
})

// One changed character is enough to fail, which is the whole claim: the document is a reading, not a text.
// This uses the real source file and a copy of the document in a temporary directory, rather than a fake
// tree, because the generator resolves `@babel/parser` from the repository - a copy of the script somewhere
// else fails on that import, which says nothing about drift.
test('one character edited by hand in the document fails the check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'segments-doc-'))
  const copy = join(dir, 'segments.md')
  const args = ['src/main/browser-manager.ts', '--segments', SEGMENTS, '--doc', copy]
  assert.equal(run(args).status, 0, 'the generator should write the document')
  const before = readFileSync(copy, 'utf8')
  assert.match(before, /moveable as it stands|needs a port designed first/, 'the document should carry a verdict')
  writeFileSync(copy, before.replace('moveable', 'moveabel'))
  const stale = run([...args, '--check'])
  assert.equal(stale.status, 1, 'a hand-edited document was accepted')
  assert.match(stale.stderr, /out of date/)
  assert.equal(run(args).status, 0, 'regenerating should settle it')
  assert.equal(run([...args, '--check']).status, 0)
  rmSync(dir, { recursive: true, force: true })
})
// The document must not carry the freeze-value reading. A wrong claim about the ceiling table was made
// once on `#119`; the correction lives in that card, and a second copy here would be a second place to
// keep right.
test('the document does not restate the freeze table', () => {
  const doc = readFileSync(join(ROOT, DOC), 'utf8')
  assert.doesNotMatch(doc, /frozen|ceiling|grandfather/i, 'the freeze table belongs to the gates, not to this table')
})

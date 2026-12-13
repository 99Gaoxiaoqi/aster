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
  // The injection must not depend on a word that only appears when the data happens to say so. The first
  // version of this test replaced 'moveable' - and once every segment had an outside caller, no segment was
  // moveable any more, so the replacement did nothing and the test passed for the wrong reason. A legend
  // cell is always there, whatever the numbers are.
  const injected = before.replace('| state fields |', '| state field |')
  assert.notEqual(injected, before, 'the injection changed nothing, so the check below proves nothing')
  writeFileSync(copy, injected)
  const stale = run([...args, '--check'])
  assert.equal(stale.status, 1, 'a hand-edited document was accepted')
  assert.match(stale.stderr, /out of date/)
  assert.equal(run(args).status, 0, 'regenerating should settle it')
  assert.equal(run([...args, '--check']).status, 0)
  rmSync(dir, { recursive: true, force: true })
})

// The column that was missing on `#121`: three setters crossed zero internal boundaries, so the tool called
// them moveable while files outside were calling them. This test holds the tool to the two readings that
// catch it - a non-zero outside caller count, and a verdict that refuses to say "moveable".
test('a public setter with outside callers is not called moveable', () => {
  const r = run(['src/main/browser-manager.ts', '--segments', SEGMENTS, '--json'])
  assert.equal(r.status, 0, r.stderr)
  const report = JSON.parse(r.stdout)
  const head = report.segments[0]
  assert.equal(head.label, '419-431')
  assert.equal(head.siblingCallsCrossing, 0, 'this segment was chosen because it crosses nothing')
  assert.ok(head.publicCallers > 0, 'setPrivateSession and setShortcutBinder are called from outside this file')
  assert.notEqual(head.verdict ?? '', 'moveable as it stands')
})
// The document must not carry the freeze-value reading. A wrong claim about the ceiling table was made
// once on `#119`; the correction lives in that card, and a second copy here would be a second place to
// keep right.
test('the document does not restate the freeze table', () => {
  const doc = readFileSync(join(ROOT, DOC), 'utf8')
  assert.doesNotMatch(doc, /frozen|ceiling|grandfather/i, 'the freeze table belongs to the gates, not to this table')
})

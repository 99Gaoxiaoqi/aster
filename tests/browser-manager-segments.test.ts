import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const DOC = 'docs/browser-manager-segments.md'
// The segments are named by their first and last method, not by line numbers: a number in a generated document
// is the one part nobody regenerates. `#121` S1a moved two lines and the table still claimed `419-431` held
// three methods - it held two, and `setWebSession` at 417 had never been inside it.
const ANCHORS =
  'setPrivateSession..setShortcutBinder,setPrivateSession..agentRunChanged,constructor..createTab,adoptOpenTab..sleepCandidates,sleepTab..relayoutSelectionCard,capturePage..tabIdOfProcess,activate..refreshLinkMode,discardQuickLook..applyReconciled,applyPresence..readTab,screenshotTab..closeAgentTab,confirmAction..splitTabId,setPageHidden..saveNow'
const run = (args: string[], cwd = ROOT) =>
  spawnSync(process.execPath, ['scripts/segments.mjs', ...args], { cwd, encoding: 'utf8' })

// The document exists so that the segmentation table can be read without running anything. The reason it
// is generated rather than written is the same one `#118` gives for the map of `src/main`: a hand-written
// table of measurements goes stale in silence, and a stale table is worse than none because the next
// reader believes a structure that no longer holds.
test('the segments document is what the generator writes', () => {
  const r = run(['src/main/browser-manager.ts', '--anchors', ANCHORS, '--doc', DOC, '--check'])
  assert.equal(r.status, 0, `${DOC} is out of date:\n${r.stdout}${r.stderr}`)
})

// One changed character is enough to fail, which is the whole claim: the document is a reading, not a text.
// This uses the real source file and a copy of the document in a temporary directory, rather than a fake
// tree, because the generator resolves `@babel/parser` from the repository - a copy of the script somewhere
// else fails on that import, which says nothing about drift.
test('one character edited by hand in the document fails the check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'segments-doc-'))
  const copy = join(dir, 'segments.md')
  const args = ['src/main/browser-manager.ts', '--anchors', ANCHORS, '--doc', copy]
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
  const r = run(['src/main/browser-manager.ts', '--anchors', ANCHORS, '--json'])
  assert.equal(r.status, 0, r.stderr)
  const report = JSON.parse(r.stdout)
  const head = report.segments[0]
  assert.equal(head.anchor, 'setPrivateSession..setShortcutBinder')
  assert.equal(head.siblingCallsCrossing, 0, 'this segment was chosen because it crosses nothing')
  assert.ok(head.publicCallers > 0, 'setPrivateSession and setShortcutBinder are called from outside this file')
  assert.notEqual(head.verdict ?? '', 'moveable as it stands')
})

// The reason the anchors exist. Inserting twenty lines anywhere in the class must change nothing but the
// resolved line numbers - if a method set, a crossing count or a caller count moved, the table is measuring
// the wrong lines and the anchors bought nothing.
//
// The copy is a temporary tree with a real `src/main` and the script, because the generator resolves
// `@babel/parser` from the repository and refuses a file it cannot find.
test('moving code twenty lines changes the ranges and nothing else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'segments-anchor-'))
  const src = readFileSync(join(ROOT, 'src/main/browser-manager.ts'), 'utf8')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  mkdirSync(join(dir, 'src/main'), { recursive: true })
  copyFileSync(join(ROOT, 'scripts/segments.mjs'), join(dir, 'scripts/segments.mjs'))
  // The generator imports `@babel/parser`, so the copy needs the dependency tree. A junction, not a copy: the
  // point of the test is the segment boundaries, and copying 426 packages to prove that would cost minutes.
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'junction')
  // Twenty blank lines before a method that sits in the middle of the class: every method after it moves down
  // twenty lines, and every anchor must follow.
  const marker = '  setPrivateSession(source:'
  assert.ok(src.includes(marker), 'the marker method moved; pick another one')
  writeFileSync(join(dir, 'src/main/browser-manager.ts'), src.replace(marker, '\n'.repeat(20) + marker))
  const read = (cwd: string) => {
    const r = spawnSync(process.execPath, ['scripts/segments.mjs', 'src/main/browser-manager.ts', '--anchors', ANCHORS, '--json'], { cwd, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout).segments as Array<Record<string, unknown>>
  }
  // Everything the anchors are supposed to preserve, and nothing that depends on the rest of the repository.
  // `publicCallers` and `external` are excluded on purpose: the temporary tree holds one file, so a scan of
  // `src/` there is not the same scan, and comparing them would fail for a reason that has nothing to do with
  // where a segment starts.
  const strip = (segs: Array<Record<string, unknown>>) =>
    segs.map((s) => ({
      anchor: s.anchor,
      methods: s.methods,
      lines: s.lines,
      stateFields: s.stateFields,
      siblingCallsInside: s.siblingCallsInside,
      siblingCallsCrossing: s.siblingCallsCrossing
    }))
  const before = read(ROOT)
  const after = read(dir)
  assert.notDeepEqual(
    before.map((s) => s.label),
    after.map((s) => s.label),
    'the ranges did not move, so the twenty inserted lines were not seen and this proves nothing'
  )
  assert.deepEqual(strip(before), strip(after), 'a move changed something other than the line numbers')
  // The junction has to go before the directory, or removing the tree walks into the repository's packages.
  rmSync(join(dir, 'node_modules'), { recursive: false, force: true })
  rmSync(dir, { recursive: true, force: true })
})
// The document must not carry the freeze-value reading. A wrong claim about the ceiling table was made
// once on `#119`; the correction lives in that card, and a second copy here would be a second place to
// keep right.
test('the document does not restate the freeze table', () => {
  const doc = readFileSync(join(ROOT, DOC), 'utf8')
  assert.doesNotMatch(doc, /frozen|ceiling|grandfather/i, 'the freeze table belongs to the gates, not to this table')
})

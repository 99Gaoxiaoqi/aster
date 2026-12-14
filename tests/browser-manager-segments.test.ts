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
  'setPrivateSession..setShortcutBinder,setPrivateSession..agentRunChanged,constructor..createTab,adoptOpenTab..sleepCandidates,sleepTab..selectionAction,capturePage..tabIdOfProcess,activate..refreshLinkMode,discardQuickLook..applyReconciled,applyPresence..readTab,openAgentTab..closeAgentTab,confirmAction..splitTabId,setPageHidden..saveNow'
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

// What the anchors are for, stated as three separate claims, because one test cannot hold all three.
//
// A temporary tree is used for the two moves: the point is what the tool does to a class when code moves,
// and a synthetic class can be moved in ways `browser-manager.ts` must not be edited to demonstrate. The tree
// gets a junction to `node_modules` because the generator imports `@babel/parser`.
const withTempTree = (source: string, body: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'segments-anchor-'))
  mkdirSync(join(dir, 'scripts/lib'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  copyFileSync(join(ROOT, 'scripts/segments.mjs'), join(dir, 'scripts/segments.mjs'))
  // The comment stripper is a separate module now; copying only the script would make the copy fail on import.
  copyFileSync(join(ROOT, 'scripts/lib/code-only.cjs'), join(dir, 'scripts/lib/code-only.cjs'))
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'junction')
  writeFileSync(join(dir, 'src/class.ts'), source)
  try {
    body(dir)
  } finally {
    // The junction has to go before the directory, or removing the tree walks into the repository's packages.
    rmSync(join(dir, 'node_modules'), { recursive: false, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
}

const readSegments = (cwd: string, anchors: string) => {
  const r = spawnSync(process.execPath, ['scripts/segments.mjs', 'src/class.ts', '--anchors', anchors, '--json'], { cwd, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout).segments as Array<Record<string, unknown>>
}

// No column needs excluding any more. The first version of the move test compared the repository against a
// temporary tree, and had to drop `publicCallers` and `external` because a scan of `src/` is not the same scan
// in a tree holding one file. Both sides of every comparison here now live in the same kind of tree, so the
// whole segment object is compared and a column added later is covered without anyone remembering to add it.

const TWENTY_COMMENT_LINES = Array.from({ length: 20 }, (_, i) => `    // filler ${i + 1}`).join('\n')
const synthetic = (fillerFirst: boolean) => `export class S {
  a(): void {
${fillerFirst ? TWENTY_COMMENT_LINES + '\n' : ''}    this.b()
${fillerFirst ? '' : TWENTY_COMMENT_LINES + '\n'}  }

  b(): void {
    this.c()
  }

  c(): void {}

  d(): void {}
}
`

// P2: twenty lines moved *inside one method body*. The file's length does not change and no method's first or
// last line moves, so nothing at all should change - not the ranges, not a count. This is the claim that a
// table of positions can still be stable, and it is the one the card asked for first.
test('moving twenty lines inside one method body changes nothing in the table', () => {
  const anchors = 'a..b,b..c,c..d'
  const results: Array<Array<Record<string, unknown>>> = []
  for (const fillerFirst of [true, false]) {
    withTempTree(synthetic(fillerFirst), (dir) => results.push(readSegments(dir, anchors)))
  }
  // Stability alone would also hold if the tool ignored the anchors and returned one segment both times, so
  // the count is asserted too: three pairs, three segments.
  assert.equal(results[0].length, 3, 'the anchors did not produce one segment per pair')
  assert.deepEqual(results[1], results[0], 'a move inside one method body changed the table')
})

// A move across a boundary: the anchors stay the same words, but the segments they name now hold different
// methods. This is the half a hardcoded range cannot do - it would keep reporting the old ownership.
test('moving a method across a boundary moves the ownership and keeps the anchor names', () => {
  const anchors = 'a..a,b..b,c..d'
  const before = `export class S {
  a(): void {}
  b(): void {}
  c(): void {}
  d(): void {}
}
`
  // `c` moves above `b`: `c..d` now holds three methods instead of two, and `b..b` still holds one. The anchors
  // keep their order, so they still resolve - a pair whose end moves above its start is refused by the tool,
  // which is the subject of the test below this one.
  const after = `export class S {
  a(): void {}
  c(): void {}
  b(): void {}
  d(): void {}
}
`
  const read = (source: string) => {
    let segments: Array<Record<string, unknown>> = []
    withTempTree(source, (dir) => {
      segments = readSegments(dir, anchors)
    })
    return segments
  }
  const first = read(before)
  const second = read(after)
  assert.deepEqual(
    first.map((s) => s.anchor),
    second.map((s) => s.anchor),
    'the anchor names are what the table is keyed by and must not move'
  )
  assert.notDeepEqual(
    first.map((s) => s.methods),
    second.map((s) => s.methods),
    'the method ownership did not follow the move, so the anchors are not resolving'
  )
})

// The control that has to stay: under the old rule - a range written as numbers - the range goes stale in
// silence. `419-431` was the S1a segment; after the setters moved it holds no method start at all, and the tool
// still printed a verdict for it. That verdict is what kept `#121` in place for three rounds.
test('a stale numeric range still yields a verdict, which is why the anchors exist', () => {
  // A range inside one method body and holding no method start, derived from the file rather than
  // written down: the first version hard-coded 820-900 and went stale the moment #166 moved 390 lines
  // out of the manager - the same failure the anchors exist to stop, one level up.
  const source = readFileSync(join(ROOT, 'src/main/browser-manager.ts'), 'utf8')
    .split(String.fromCharCode(10))
    .map((line) => line.replace(String.fromCharCode(13), ''))
  const start = source.findIndex((line) => /^  createTab\(/.test(line))
  assert.ok(start > 0, 'createTab is not in the manager any more: pick another method for this range')
  const range = `${start + 12}-${start + 40}`
  const r = run(['src/main/browser-manager.ts', '--segments', range, '--json'])
  assert.equal(r.status, 0, 'the tool accepts a range that holds no method; the test records what that costs')
  const segment = JSON.parse(r.stdout).segments[0]
  assert.equal(segment.methods, 0, 'the stale range is expected to hold no method start')
  assert.equal(segment.verdict, 'moveable as it stands', 'an empty segment is still given a verdict')
})
// The document must not carry the freeze-value reading. A wrong claim about the ceiling table was made
// once on `#119`; the correction lives in that card, and a second copy here would be a second place to
// keep right.
test('the document does not restate the freeze table', () => {
  const doc = readFileSync(join(ROOT, DOC), 'utf8')
  assert.doesNotMatch(doc, /frozen|ceiling|grandfather/i, 'the freeze table belongs to the gates, not to this table')
})

// The column `#122` could not have known it needed: a segment whose every caller is in this same file reads 0
// on both of the older columns, and the verdict used to call that moveable. `#89` hit it on the wake path -
// `reviveSuspended` and `applyWakeBudget` had three callers, all inside `BrowserManager`.
//
// Two sides, because "any caller blocks a move" would be as wrong as "no outside caller means free": three
// same-file callers is a port question, one is an edit.
test('same-file callers are counted, and they move the verdict', () => {
  const many = `export class S {
  a(): void { this.b(); this.b(); this.b() }
  b(): void {}
}
`
  const one = `export class S {
  a(): void { this.b() }
  b(): void {}
}
`
  const read = (source: string) => {
    let segment: Record<string, unknown> = {}
    withTempTree(source, (dir) => {
      segment = readSegments(dir, 'b..b')[0] ?? {}
    })
    return segment
  }
  const heavy = read(many)
  assert.equal(heavy.siblingCallsCrossing, 0, 'the fixture must cross nothing, or this is not the case under test')
  assert.equal(heavy.publicCallers, 0, 'and nothing outside the file may call it')
  assert.equal(heavy.inboundCallers, 3, 'three calls to b() from a() in the same file')
  assert.notEqual(heavy.verdict, 'moveable as it stands', 'a segment with three same-file callers needs a port')

  const light = read(one)
  assert.equal(light.inboundCallers, 1)
  assert.equal(light.verdict, 'moveable as it stands', 'one same-file caller is an edit, not a port')
})

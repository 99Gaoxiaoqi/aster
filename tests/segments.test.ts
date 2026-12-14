import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The repository is handed to the tests by scripts/run-tests.mjs.
const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const run = (args: string[]) => spawnSync(process.execPath, ['scripts/segments.mjs', ...args], { cwd: ROOT, encoding: 'utf8' })

// The numbers in the #105 table are only worth anything if they can be recomputed by the person reading
// them. This test is not about the exact counts - those move whenever the file is refactored, and pinning
// them would make the test fail for the right reason at the wrong time. It is about the tool answering at
// all: a measurement that prints nothing looks exactly like a file with nothing in it.
test('the segmentation tool reports the class it measured', () => {
  const r = run([])
  assert.equal(r.status, 0, `segments.mjs failed:\n${r.stdout}${r.stderr}`)
  assert.match(r.stdout, /browser-manager\.ts: class \d+-\d+, \d+ methods, \d+ module-level functions/)
  assert.match(r.stdout, /cheapest internal cut: after `[^`]+` \(line \d+\), \d+ crossing calls/)
})

test('the tool reports every measurement the table needs, and none of them is empty', () => {
  const r = run(['--json'])
  assert.equal(r.status, 0, r.stderr)
  const report = JSON.parse(r.stdout) as {
    methods: number
    segments: { methods: number; lines: number; siblingCallsInside: number; siblingCallsCrossing: number; stateFields: number }[]
    medianCrossing: number
  }
  assert.ok(report.methods > 100, `a class this size should report many methods, got ${report.methods}`)
  assert.ok(report.segments.length > 0, 'the default run should measure at least the whole class')
  for (const segment of report.segments) {
    assert.ok(segment.methods > 0, 'a segment with no methods means the range missed everything')
    assert.ok(segment.lines > 0, 'a segment with no lines means the range missed everything')
    assert.equal(typeof segment.siblingCallsCrossing, 'number')
    assert.equal(typeof segment.stateFields, 'number')
  }
  assert.ok(report.medianCrossing > 0, 'every boundary crossing zero would mean the call graph was not read')
})

// A named range is measured on its own, which is how the table's rows were produced.
test('a named range is measured by itself', () => {
  const whole = run(['--json'])
  const report = JSON.parse(whole.stdout) as { classStart: number; classEnd: number }
  const part = run(['--json', '--segments', `${report.classStart}-${report.classStart + 40}`])
  assert.equal(part.status, 0, part.stderr)
  const narrowed = JSON.parse(part.stdout) as { methods: number; segments: { methods: number }[] }
  assert.ok(narrowed.segments[0].methods < 40, 'a 40-line range should hold far fewer methods than the file')
  assert.equal(whole.status, 0)
})

// A missing file is an error, not a measurement of zero. Everything this tool prints is a count, and a
// count of zero from a file that was never read is the most confidently wrong number it could print.
test('a missing file is an error rather than an empty report', () => {
  const r = run(['src/main/does-not-exist.ts'])
  assert.equal(r.status, 2, 'a missing file should fail loudly')
  assert.match(r.stderr, /does not exist/)
  assert.equal(r.stdout, '', 'nothing should be printed as if it were a reading')
})

// A mention of a call inside a comment is not a call site. The old text scan counted it: one doc comment in
// `test-hooks.ts` moved a row of the table from 27 to 29 and made that segment look as though it needed a port.
// Measured on this fixture: before the stripper the inbound count is 2, after it is 1.
//
// Both directions are asserted in one number, because a stripper that removes too much passes "the comment is
// gone" just as easily as one that removes nothing: the comment mention must not count, and the real call in
// the same method must.
test('a call in a comment is not a call site, and a real one still is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'segments-comment-'))
  mkdirSync(join(dir, 'scripts/lib'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  copyFileSync(join(ROOT, 'scripts/segments.mjs'), join(dir, 'scripts/segments.mjs'))
  copyFileSync(join(ROOT, 'scripts/lib/code-only.cjs'), join(dir, 'scripts/lib/code-only.cjs'))
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'junction')
  writeFileSync(
    join(dir, 'src/class.ts'),
    [
      'export class Probe {',
      '  public one(): void {}',
      '  public two(): void {',
      '    // this.one() in a comment is not a call site',
      '    const f = (): void => this.one()',
      '    f()',
      '  }',
      '}',
      ''
    ].join(String.fromCharCode(10))
  )
  try {
    const r = spawnSync(process.execPath, ['scripts/segments.mjs', 'src/class.ts', '--segments', '1-2', '--json'], {
      cwd: dir,
      encoding: 'utf8'
    })
    assert.equal(r.status, 0, r.stderr)
    const report = JSON.parse(r.stdout) as { segments: { inboundCallers: number }[] }
    assert.equal(report.segments[0].inboundCallers, 1, 'one real call, one mention inside a comment: 2 means the comment counted')
  } finally {
    rmSync(join(dir, 'node_modules'), { recursive: false, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

﻿// ---- top-level function mode (`--unit function`, or auto when the file has no class).

const functionReport = (args: string[]) => {
  const r = run(args)
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout) as {
    unit: string
    totalLines: number
    logicLines: number
    topLevelFunctions: number
    importSegments: number
    segmentLineSum: number
    gapLines: number
    overlapLines: number
    segmentLogicSum: number
    gapLogic: number
    logicCoverageOk: boolean
    coverageOk: boolean
    callEdges: number
    segments: Array<{
      functions: number
      raw: number
      logic: number | null
      callsInside: number
      callsCrossing: number
      publicCallers: number
      inboundCallers: number
    }>
  }
}

test('function mode measures class-less source, including a renderer .tsx file', () => {
  const auto = functionReport(['src/main/index.ts', '--json'])
  const explicit = functionReport(['src/agent/index.ts', '--unit', 'function', '--json'])
  const renderer = functionReport(['src/renderer/src/chrome.tsx', '--unit', 'function', '--json'])
  assert.ok(auto.topLevelFunctions > 10)
  assert.ok(explicit.topLevelFunctions > 10)
  assert.ok(renderer.topLevelFunctions > 0)
  for (const report of [auto, explicit, renderer]) {
    assert.equal(report.unit, 'function')
    assert.ok(report.topLevelFunctions > 0, `expected top-level functions, got ${report.topLevelFunctions}`)
    assert.ok(report.importSegments > 0, 'the import preamble must be its own segment')
    assert.ok(report.logicLines > 0, 'the logic line total must be read')
    assert.ok(report.callEdges > 0, 'a file this size with zero call edges means the graph was not read')
    assert.equal(
      report.segmentLineSum - report.overlapLines + report.gapLines,
      report.totalLines,
      'segment lines + gaps must equal wc -l'
    )
    assert.equal(report.coverageOk, true)
    assert.equal(report.logicCoverageOk, true)
    assert.equal(
      report.segmentLogicSum + report.gapLogic,
      report.logicLines,
      'segment logic + gap logic must equal the arch-gates total'
    )
    for (const segment of report.segments) {
      assert.equal(typeof segment.functions, 'number')
      assert.ok(segment.raw > 0, 'a zero-line segment means the range missed everything')
      assert.equal(typeof segment.callsInside, 'number')
      assert.equal(typeof segment.callsCrossing, 'number')
      assert.equal(typeof segment.publicCallers, 'number')
      assert.equal(typeof segment.inboundCallers, 'number')
    }
  }
})

test('the class mode output is byte-identical with and without --unit class', () => {
  const before = run(['--json'])
  const after = run(['--unit', 'class', '--json'])
  assert.equal(before.status, 0, before.stderr)
  assert.equal(after.status, before.status, after.stderr)
  assert.equal(after.stdout, before.stdout, '--unit class changed the class report')
})

const withFunctionTree = <T>(source: string, body: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'segments-functions-'))
  mkdirSync(join(dir, 'scripts/lib'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  copyFileSync(join(ROOT, 'scripts/segments.mjs'), join(dir, 'scripts/segments.mjs'))
  copyFileSync(join(ROOT, 'scripts/lib/code-only.cjs'), join(dir, 'scripts/lib/code-only.cjs'))
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'junction')
  writeFileSync(join(dir, 'src/functions.ts'), source)
  try {
    return body(dir)
  } finally {
    // The junction has to go before the directory, or removing the tree walks into the repository's packages.
    rmSync(join(dir, 'node_modules'), { recursive: false, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a cross-segment call changes the edge count instead of leaving it empty', () => {
  const read = (source: string) =>
    withFunctionTree(source, (dir) => {
      const r = spawnSync(
        process.execPath,
        ['scripts/segments.mjs', 'src/functions.ts', '--unit', 'function', '--segments', '1-1,2-2', '--json'],
        { cwd: dir, encoding: 'utf8' }
      )
      assert.equal(r.status, 0, r.stderr)
      return JSON.parse(r.stdout) as { callEdges: number; segments: Array<{ callsCrossing: number }> }
    })
  const before = read('function a(): void {}\nfunction b(): void {}\n')
  const after = read('function a(): void { b() }\nfunction b(): void {}\n')
  assert.equal(before.callEdges, 0, 'the control file must start with no call edge')
  assert.equal(before.segments[0].callsCrossing, 0)
  assert.equal(after.callEdges, 1, 'the injected call did not reach the graph')
  assert.equal(after.segments[0].callsCrossing, 1, 'the injected call crossed the segment boundary')
})

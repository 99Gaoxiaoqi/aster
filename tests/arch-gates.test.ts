import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The repository is handed to the tests by scripts/run-tests.mjs. Working it out from cwd would still
// point at *a* real directory when the run happens somewhere else, and then the gates would be checking
// the wrong tree and passing for it.
const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())

// 这些闸的判据在脚本里（导入图、文件上限、装配根不增长），测试只保证"它真的被跑到了"。
// 一条没人执行的架构规则，等于一条不存在的规则——今晚已经因为"结构建完、没人接"吃过五次亏。
test('the architecture gates pass on the current tree', () => {
  const run = spawnSync(process.execPath, ['scripts/arch-gates.mjs', '--json'], { cwd: ROOT, encoding: 'utf8' })
  const output = `${run.stdout}${run.stderr}`
  assert.equal(run.status, 0, `architecture gates failed:\n${output}`)
  const results = JSON.parse(run.stdout) as { name: string; ok: boolean; detail: string }[]
  assert.ok(results.length >= 3, 'expected the gate script to report every gate it ran')
  assert.ok(results.every((r) => r.ok), output)
})

// 类型检查是"能不能合"的一部分，而不是另一个人的事：`npm run build` 走 esbuild，不做类型检查，
// 所以一个 TS2379 可以在 build 0、套件全绿的情况下留在 main 上（真发生过一次，2026-12-12）。
test('the tree typechecks', () => {
  for (const project of ['tsconfig.node.json', 'tsconfig.web.json']) {
    const run = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', project, '--noEmit'], {
      cwd: ROOT,
      encoding: 'utf8'
    })
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
    assert.equal(run.status, 0, `${project} has type errors:\n${output}`)
  }
})

// A gate that has never been seen to fail is a belief, not a check. The cycle gate shipped blind to
// import shapes this codebase actually writes (measured on ecbae47: 60 of 1,008 edges missing, across
// 40 files), and was then found blind to a third one - `import './x'`, which has no `from` and no
// parentheses. Each shape below gets a case that turns red if the gate ever stops seeing it.
//
// The fixture is built in the OS temp directory from the real script, not stored in the repository:
// a checked-in fixture tree would be one more copy of src/ to keep in step with the ceilings and the
// composition root. Each case first proves the fixture green without a cycle, so the red that follows
// can only be the cycle - not a fixture that fails for its own reasons.

type GateResult = { name: string; ok: boolean; detail: string }
type GateRun = { status: number | null; output: string; cycle: GateResult | undefined; failed: string[] }
type CycleStyle = 'multiline' | 'dynamic' | 'side-effect'

/** A minimal tree the gate can read: one small src/, and the script under test copied in beside it. */
function makeFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aster-arch-gates-'))
  copyFileSync(join(ROOT, 'scripts', 'arch-gates.mjs'), join(dir, 'arch-gates.mjs'))
  mkdirSync(join(dir, 'src', 'main'), { recursive: true })
  // Two of the three gates read this file; it has to exist and stay small for the fixture to be green.
  writeFileSync(join(dir, 'src', 'main', 'index.ts'), 'export const assembled = true\n')
  return dir
}

function addCycle(dir: string, style: CycleStyle): string[] {
  const src = join(dir, 'src')
  if (style === 'multiline') {
    // The `from` sits on its own line, which is what a `[^'"\n]*` pattern cannot cross.
    writeFileSync(join(src, '__cycleA.ts'), "import {\n  b\n} from './__cycleB'\n\nexport const a = b + 1\n")
    writeFileSync(join(src, '__cycleB.ts'), "import { a } from './__cycleA'\n\nexport const b = a + 1\n")
    return ['__cycleA.ts', '__cycleB.ts']
  }
  if (style === 'dynamic') {
    writeFileSync(join(src, '__dynamicA.ts'), "export const loadB = () => import('./__dynamicB')\n")
    writeFileSync(join(src, '__dynamicB.ts'), "export const loadA = () => import('./__dynamicA')\n")
    return ['__dynamicA.ts', '__dynamicB.ts']
  }
  // No `from`, no parentheses: only a pattern that starts at `import` sees this edge at all.
  writeFileSync(join(src, '__sideA.ts'), "import './__sideB'\n\nexport const a = 1\n")
  writeFileSync(join(src, '__sideB.ts'), "import './__sideA'\n\nexport const b = 2\n")
  return ['__sideA.ts', '__sideB.ts']
}

function runGate(dir: string): GateRun {
  const run = spawnSync(process.execPath, ['arch-gates.mjs', '--json'], { cwd: dir, encoding: 'utf8' })
  const output = `${run.stdout}${run.stderr}`
  let results: GateResult[] = []
  try {
    results = JSON.parse(run.stdout) as GateResult[]
  } catch {
    // Left empty on purpose: the caller reports the raw output, which is the useful part.
  }
  return {
    status: run.status,
    output,
    cycle: results.find((r) => r.name === 'no-new-import-cycles'),
    failed: results.filter((r) => !r.ok).map((r) => r.name)
  }
}

for (const [style, label] of [
  ['multiline', 'a cycle whose `from` is on its own line'],
  ['dynamic', 'a cycle written with dynamic import()'],
  ['side-effect', 'a cycle written with side-effect import']
] as const) {
  test(`${label} still counts as a cycle`, () => {
    const dir = makeFixture()
    try {
      const clean = runGate(dir)
      assert.equal(clean.status, 0, `the fixture without a cycle must be green, or the red below proves nothing:\n${clean.output}`)
      // The edge count is the gate's own blind-spot alarm: a gate that suddenly sees fewer edges must
      // say so in a number, instead of passing quietly.
      assert.match(clean.cycle?.detail ?? '', /edges=\d+/, `expected the cycle gate to report its edge count:\n${clean.output}`)

      const files = addCycle(dir, style)
      const dirty = runGate(dir)
      const detail = dirty.cycle?.detail ?? ''
      assert.notEqual(dirty.status, 0, `the gate stayed green on ${style}:\n${dirty.output}`)
      // Only the cycle gate may fail here: the other two going red would mean the fixture is wrong, and
      // then this case would report a red that has nothing to do with the import shape under test.
      assert.deepEqual(dirty.failed, ['no-new-import-cycles'], `expected only the cycle gate to fail:\n${dirty.output}`)
      assert.match(detail, /new cycle\(s\)/, detail)
      for (const file of files) assert.ok(detail.includes(file), `expected ${file} in "${detail}"`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

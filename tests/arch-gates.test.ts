import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// The repository is handed to the tests by scripts/run-tests.mjs. Working it out from cwd would still
// point at *a* real directory when the run happens somewhere else, and then the gates would be checking
// the wrong tree and passing for it.
const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())

// 冻结测试用一个只在夹具里存在的条目。往复制过去的脚本里注入这一行，让测试不随今天恰好
// 冻结了哪些真实文件而失效；真实清单由第一条“current tree”测试负责。
const FIXTURE_FROZEN_KEY = 'renderer/src/__fixture-frozen.tsx'
const FIXTURE_FROZEN_CEILING = 1400

// 这些闸的判据在脚本里（导入图、文件上限、装配根不增长），测试只保证"它真的被跑到了"。
// 一条没人执行的架构规则，等于一条不存在的规则——今晚已经因为"结构建完、没人接"吃过五次亏。
test('the architecture gates pass on the current tree', () => {
  const run = spawnSync(process.execPath, ['scripts/arch-gates.mjs', '--json'], { cwd: ROOT, encoding: 'utf8' })
  const output = `${run.stdout}${run.stderr}`
  assert.equal(run.status, 0, `architecture gates failed:\n${output}`)
  const results = JSON.parse(run.stdout) as { name: string; ok: boolean; detail: string }[]
  assert.ok(results.length >= 3, 'expected the gate script to report every gate it ran')
  assert.ok(results.every((r) => r.ok), output)
  const ceiling = results.find((r) => r.name === 'no-file-above-ceiling')
  assert.ok(ceiling, output)
  assert.doesNotMatch(
    ceiling.detail,
    /drop from list: [^)]*renderer\/src\/chrome\.tsx/,
    `chrome.tsx is under the ceiling, so a freeze entry for it is stale:\n${ceiling.detail}`
  )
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
type GateRun = { status: number | null; output: string; gates: GateResult[]; cycle: GateResult | undefined; failed: string[] }
type CycleStyle = 'multiline' | 'dynamic' | 'side-effect'

/** A minimal tree the gate can read: one small src/, and the script under test copied in beside it. */
function makeFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aster-arch-gates-'))
  const scriptPath = join(dir, 'arch-gates.mjs')
  copyFileSync(join(ROOT, 'scripts', 'arch-gates.mjs'), scriptPath)
  const script = readFileSync(scriptPath, 'utf8')
  const marker = 'const GRANDFATHERED = new Map(['
  assert.equal(script.split(marker).length, 2, 'the fixture needs one freeze-list insertion point')
  const eol = script.includes('\r\n') ? '\r\n' : '\n'
  writeFileSync(
    scriptPath,
    script.replace(marker, `${marker}${eol}  ['${FIXTURE_FROZEN_KEY}', ${FIXTURE_FROZEN_CEILING}],`)
  )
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
    gates: results,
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

// 冻结的是"逻辑行"，不是总行：注释是"下一次改动不必重新踩坑"的凭证，把说明算成熵，就会用闸挡住
// 我们自己花钱买来的东西（199af75 给一条点击路径写了 13 行说明，闸就红了）。下面三条各看一件事：
//   ① 注释再多也不涨（总行早过 1,000 也不涨）
//   ② 冻结文件能加说明、不能加逻辑
//   ③ 文件掉到线下之后，清单里的名字要点出来该删了
const FROZEN = join('src', FIXTURE_FROZEN_KEY)
const FROZEN_CEILING = FIXTURE_FROZEN_CEILING

/** `count` 行逻辑 + `comments` 行注释：两个数分开给，测试才有东西可断言。 */
function writeSource(dir: string, relPath: string, logic: number, comments: number): void {
  const target = join(dir, relPath)
  mkdirSync(dirname(target), { recursive: true })
  const lines: string[] = []
  for (let i = 0; i < logic; i += 1) lines.push(`export const value${i} = ${i}`)
  for (let i = 0; i < comments; i += 1) lines.push(`// why this is the way it is, part ${i}`)
  writeFileSync(target, `${lines.join('\n')}\n`)
}

function ceilingGate(run: GateRun): GateResult | undefined {
  return run.gates.find((r) => r.name === 'no-file-above-ceiling')
}

test('comments are free even when the raw line count passes the ceiling', () => {
  const dir = makeFixture()
  try {
    // 1,000 行逻辑 + 300 行注释 = 1,301 行原文。按总行量它会红，按逻辑行它在线上。
    writeSource(dir, join('src', '__explained.ts'), 1000, 300)
    const run = runGate(dir)
    assert.equal(run.status, 0, `comments must not count as growth:\n${run.output}`)
    assert.match(ceilingGate(run)?.detail ?? '', /ceiling 1000 logic lines/, `the gate must say what it counts:\n${run.output}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a frozen file may be explained, not grown', () => {
  const dir = makeFixture()
  try {
    writeSource(dir, FROZEN, FROZEN_CEILING, 0)
    const clean = runGate(dir)
    assert.equal(clean.status, 0, `the fixture at the frozen number must be green:\n${clean.output}`)

    // 10 行注释：总行数已经越过冻结值，逻辑行没动。
    writeSource(dir, FROZEN, FROZEN_CEILING, 10)
    const explained = runGate(dir)
    assert.equal(explained.status, 0, `ten comment lines must be free:\n${explained.output}`)

    // 1 行逻辑：这正是闸该拦的那一行。
    writeSource(dir, FROZEN, FROZEN_CEILING + 1, 10)
    const grown = runGate(dir)
    assert.notEqual(grown.status, 0, `one logic line must be red:\n${grown.output}`)
    assert.deepEqual(grown.failed, ['no-file-above-ceiling'], `only the ceiling gate may fail here:\n${grown.output}`)
    // 两个数都要出现在报错里：只报一个数时，读的人看不出它到底在比哪个。
    assert.match(ceilingGate(grown)?.detail ?? '', /grew 1400->1401 logic lines \(1412 total\)/, grown.output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a frozen file that fell under the ceiling is named for deletion', () => {
  const dir = makeFixture()
  try {
    writeSource(dir, FROZEN, 900, 0)
    const run = runGate(dir)
    assert.equal(run.status, 0, `a file under the ceiling is still green:\n${run.output}`)
    // 清单等于现实：名字留着而文件已经不需要它，和少了名字一样是谎。
    // 报错里同时会出现 main/index.ts：它也在冻结清单里，而 fixture 那个装配根只有一行。这两处是已知的
    // 双源（ROOT_CEILING 与清单各管一半），所以这里只钉住"被测的那个名字出现过"。
    assert.match(ceilingGate(run)?.detail ?? '', /drop from list: [^)]*renderer\/src\/__fixture-frozen\.tsx/, run.output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('an equivalent move keeps the number equal and stays green', () => {
  const dir = makeFixture()
  try {
    // f469733 是真实样本：把根上的一段搬进族文件，总行 −1、逻辑行不变，闸必须是绿的。
    // 这条钉住的是 `<=` 而不是 `<`：谁把"只减不增"改成"必须变小"，等价搬迁立刻被判红，
    // 然后下一步就是给闸加豁免——判据跟着数走的第一种死法。
    writeSource(dir, FROZEN, FROZEN_CEILING, 0)
    assert.equal(runGate(dir).status, 0, 'the fixture at the frozen number must be green')

    // 内容全换、行数不变：搬家之后就是这个形状。
    const target = join(dir, FROZEN)
    const moved: string[] = []
    for (let i = 0; i < FROZEN_CEILING; i += 1) moved.push(`export const moved${i} = value${i}`)
    writeFileSync(target, `${moved.join('\n')}\n`)

    const run = runGate(dir)
    assert.equal(run.status, 0, `an equal count must stay green:\n${run.output}`)
    assert.doesNotMatch(ceilingGate(run)?.detail ?? '', /grew/, `nothing grew here:\n${run.output}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
// 族边界：同一个目录下的模块不许互相 import。`ipc/tabs.ts` 直接 import `ipc/skills.ts` 的内部函数，
// 闸不会红，下一个人就会照着做——这条闸管的就是"照着做"之前的那个瞬间。
// 三条各看一件事：
//   ① 值 import 同目录兄弟 ⇒ 红（而且只有这一条闸红）
//   ② `import type` 同目录兄弟 ⇒ 绿（类型被擦除，不产生运行时耦合）
//   ③ 白名单里的条目已经不存在 ⇒ 红（清单等于现实，不是只覆盖现实）
function siblingGate(run: GateRun): GateResult | undefined {
  return run.gates.find((r) => r.name === 'no-sibling-imports')
}

test('a module may not import its sibling', () => {
  const dir = makeFixture()
  try {
    mkdirSync(join(dir, 'src', 'main', 'ipc'), { recursive: true })
    writeFileSync(join(dir, 'src', 'main', 'ipc', 'skills.ts'), 'export const skills = 1\n')
    writeFileSync(join(dir, 'src', 'main', 'ipc', 'tabs.ts'), "import { skills } from './skills'\n\nexport const tabs = skills\n")

    const run = runGate(dir)
    assert.notEqual(run.status, 0, `a sibling import must be red:\n${run.output}`)
    assert.deepEqual(run.failed, ['no-sibling-imports'], `only the sibling gate may fail here:\n${run.output}`)
    assert.match(siblingGate(run)?.detail ?? '', /main\/ipc\/tabs\.ts -> \.\/skills/, run.output)
    // 每个族的计数都要出现在输出里：只报总数时，读的人不知道是哪个族在溶解。
    assert.match(siblingGate(run)?.detail ?? '', /main\/ipc=1, main\/protocol\/pages=0/, run.output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a type-only sibling import is allowed, because it is erased', () => {
  const dir = makeFixture()
  try {
    mkdirSync(join(dir, 'src', 'main', 'ipc'), { recursive: true })
    writeFileSync(join(dir, 'src', 'main', 'ipc', 'types.ts'), 'export type Row = { id: number }\n')
    writeFileSync(join(dir, 'src', 'main', 'ipc', 'tabs.ts'), "import type { Row } from './types'\n\nexport const tabs: Row = { id: 1 }\n")

    const run = runGate(dir)
    assert.equal(run.status, 0, `import type must stay green:\n${run.output}`)
    assert.match(siblingGate(run)?.detail ?? '', /main\/ipc=0/, run.output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a whitelist entry for an import that is gone is named for deletion', () => {
  const dir = makeFixture()
  try {
    // 清单等于现实：条目留着而那个 import 已经不存在，和少了条目一样是谎。
    const script = join(dir, 'arch-gates.mjs')
    const text = readFileSync(script, 'utf8')
    writeFileSync(script, text.replace('const KNOWN_SIBLING_IMPORTS = []', "const KNOWN_SIBLING_IMPORTS = ['main/ipc/tabs.ts -> ./skills']"))

    const run = runGate(dir)
    assert.notEqual(run.status, 0, `a stale whitelist line must be red:\n${run.output}`)
    assert.deepEqual(run.failed, ['no-sibling-imports'], `only the sibling gate may fail here:\n${run.output}`)
    assert.match(siblingGate(run)?.detail ?? '', /known sibling import\(s\) gone, delete the line\(s\): main\/ipc\/tabs\.ts -> \.\/skills/, run.output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

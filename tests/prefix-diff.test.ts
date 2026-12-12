import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * `scripts/prefix-diff.mjs` 的存在理由是 `#106` 刀 4：把会话状态搬出 `agent/index.ts` 要做几百处
 * "在名字前插一个前缀"，而这种改动的失败方式是**静默的** —— 前缀落到一个同名局部变量上时，
 * 代码照样编译，读的却是模块状态。
 *
 * 所以仪器本身要有人守。三条：
 *   ① 空 diff 必须报 0 处（否则它可能永远返回绿）
 *   ② 合成的影子用例必须被标出来，且**指向这一行真正用到的那个名字**
 *   ③ 关掉影子检测再跑 ② 必须从 N 处变成 0 处（证明 ② 的红是检测器给的，不是运气）
 */
const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const SCRIPT = join(ROOT, 'scripts', 'prefix-diff.mjs')

const run = (args: string[]) => {
  const out = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' })
  return { status: out.status, text: `${out.stdout}${out.stderr}` }
}

const makePair = (before: string, after: string): [string, string, string] => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-prefix-diff-'))
  const a = join(dir, 'before.ts')
  const b = join(dir, 'after.ts')
  writeFileSync(a, before)
  writeFileSync(b, after)
  return [dir, a, b]
}

test('① an unchanged file reports zero changed lines, not a clean bill of health from doing nothing', () => {
  const source = join(ROOT, 'src', 'agent', 'index.ts')
  const result = run([source, source, '--fields', 'chat,status,transcript'])
  assert.equal(result.status, 0, result.text)
  // 这一条同时证明脚本真的读了文件：0 处改动 + 0 处违规，而不是 usage 退出的 0。
  assert.match(result.text, /^0 changed line\(s\); 0 not a prefix insertion; 0 shadowed/m, result.text)
})

test('② a prefix that lands on a shadowed name is reported, and names the right variable', () => {
  const [dir, before, after] = makePair(
    [
      'const card = { transcript: [] }',
      'export function f(input: unknown) {',
      '  const { transcript } = input as { transcript: unknown[] }',
      '  transcript.push(1)',
      '  const status = "running"',
      '  return { transcript, status }',
      '}',
      'const real = transcript.length',
      'status = "idle"',
      '',
    ].join('\n'),
    [
      'const card = { transcript: [] }',
      'export function f(input: unknown) {',
      '  const { transcript } = input as { transcript: unknown[] }',
      '  session.transcript.push(1)',
      '  const status = "running"',
      '  return { transcript, status }',
      '}',
      'const real = session.transcript.length',
      'session.status = "idle"',
      '',
    ].join('\n')
  )
  try {
    const result = run([before, after, '--fields', 'chat,status,transcript,provider'])
    assert.equal(result.status, 1, `a shadowed prefix must fail the run:\n${result.text}`)
    // 一条，不是三条。旧的正则版在这里报 3：它把 `status = 'idle'`（模块级赋值）也算成影子，
    // 因为那个函数里有一个局部 `const status` —— 但那一行在函数外面，模块级的 status 就是模块级的。
    // 这正是席位说的洞二方向：块扫描把"名字出现在同一块里"当成了"这一行绑定到它"。
    // 换成语法树之后只剩真正的那一条：line 4 的 transcript 是解构出来的局部。
    assert.equal((result.text.match(/^SHADOW /gm) ?? []).length, 1, result.text)
    assert.match(result.text, /line 4: transcript refers to a local bound by an enclosing function/, result.text)
    assert.doesNotMatch(result.text, /line 9:/, 'line 9 is module level: a local inside the function does not shadow it')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('③ the same run without the shadow check reports zero, so ② is the detector talking', () => {
  const [dir, before, after] = makePair(
    ['const card = { transcript: [] }', 'export function f(input: unknown) {', '  const { transcript } = input as { transcript: unknown[] }', '  transcript.push(1)', '}', ''].join('\n'),
    ['const card = { transcript: [] }', 'export function f(input: unknown) {', '  const { transcript } = input as { transcript: unknown[] }', '  session.transcript.push(1)', '}', ''].join('\n')
  )
  try {
    const withCheck = run([before, after, '--fields', 'transcript'])
    assert.equal(withCheck.status, 1, withCheck.text)
    assert.equal((withCheck.text.match(/^SHADOW /gm) ?? []).length, 1, withCheck.text)

    const without = run([before, after, '--fields', 'transcript', '--no-shadow'])
    assert.equal(without.status, 0, without.text)
    assert.equal((without.text.match(/^SHADOW /gm) ?? []).length, 0, without.text)
    assert.match(without.text, /^1 changed line\(s\); 0 not a prefix insertion; 0 shadowed/m, without.text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an edit that is not a prefix insertion is rejected, so the checker cannot bless any diff', () => {
  const [dir, before, after] = makePair(
    ['const a = 1', 'status = "idle"', ''].join('\n'),
    ['const a = 2', 'session.status = "idle"', ''].join('\n')
  )
  try {
    const result = run([before, after, '--fields', 'status'])
    assert.equal(result.status, 1, result.text)
    assert.match(result.text, /line 1: not a pure prefix insertion/, result.text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


// The seat's fixture, and the reason this file reads a syntax tree at all. `const { transcript: t } = card`
// binds `t`; `transcript` there is the property being read. Prefixing the module field on the line above is
// correct and must pass - a checker that rejects correct edits is not usable on 68 of them.
test('a renamed destructuring key does not shadow the field: a correct prefix is accepted', () => {
  const [dir, before, after] = makePair(
    ['function boot() {', '  transcript.push(1)', '  const { transcript: t } = card', '  void t', '}', ''].join('\n'),
    ['function boot() {', '  session.transcript.push(1)', '  const { transcript: t } = card', '  void t', '}', ''].join('\n')
  )
  try {
    const result = run([before, after, '--fields', 'transcript'])
    assert.equal(result.status, 0, `a correct edit must pass:\n${result.text}`)
    assert.equal((result.text.match(/^SHADOW /gm) ?? []).length, 0, result.text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// The other direction, and it must stay true: a parameter that IS the name is a local, so the prefix reads
// the wrong thing. Fixing the key case above must not turn this one green.
test('a destructured parameter still shadows, so fixing the key case did not disarm the check', () => {
  const [dir, before, after] = makePair(
    ['function boot({ status }: { status: string }) {', "  status = 'running'", '}', ''].join('\n'),
    ['function boot({ status }: { status: string }) {', "  session.status = 'running'", '}', ''].join('\n')
  )
  try {
    const result = run([before, after, '--fields', 'status'])
    assert.equal(result.status, 1, result.text)
    assert.match(result.text, /SHADOW line 2: status refers to a local bound by an enclosing function/, result.text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Optional chaining is a different node type from a plain member expression, and leaving it out is how a
// count said 7 where the truth was 9: `chat?.wireHistory` fell through and was counted as a use of the
// field. Both shapes must be recognised as somebody else's property.
test('a property reached through optional chaining is not a reference to the field', () => {
  const [dir, before, after] = makePair(
    ['const chat = get()', 'wireHistory = chat?.wireHistory ?? []', ''].join('\n'),
    ['const chat = get()', 'wireHistory = chat?.wireHistory ?? []', ''].join('\n')
  )
  try {
    const report = run([before, '--report-bindings', '--fields', 'wireHistory'])
    // Two identifiers: the bare left-hand side (a reference - it writes the field) and the one behind `?.`
    // (another object's property, not a reference). Counting 2 here is the bug this test exists for.
    assert.match(report.text, /0 nested binding\(s\), 0 module-level binding\(s\), 1 reference\(s\)/, report.text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// And when someone does prefix it, the message has to name that mistake: a reader told only "not a pure
// prefix insertion" goes looking at the shape of the line instead of at the property they just renamed.
test('prefixing another object member is reported as that, not as a malformed edit', () => {
  const [dir, before, after] = makePair(
    ['wireHistory = chat?.wireHistory ?? []', ''].join('\n'),
    ['session.wireHistory = chat?.session.wireHistory ?? []', ''].join('\n')
  )
  try {
    const result = run([before, after, '--fields', 'wireHistory'])
    assert.equal(result.status, 1, result.text)
    assert.match(result.text, /the prefix was added before a member of another object/, result.text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
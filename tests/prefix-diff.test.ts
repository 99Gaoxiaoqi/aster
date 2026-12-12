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
    assert.equal((result.text.match(/^SHADOW /gm) ?? []).length, 3, result.text)
    // 每条消息必须说**这一行用到的那个名字**：第一版报的是"作用域里第一个被声明的名字"，
    // 于是 transcript 那行被告知有一个局部 status —— 检测对、消息错，读的人会去修错的地方。
    assert.match(result.text, /transcript is destructured in this scope/, result.text)
    assert.match(result.text, /a local status is declared in this scope/, result.text)
    assert.doesNotMatch(result.text, /line 4: a local status/, 'line 4 uses transcript, not status')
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

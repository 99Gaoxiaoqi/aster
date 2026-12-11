import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

// 这些闸的判据在脚本里（导入图、文件上限、装配根不增长），测试只保证"它真的被跑到了"。
// 一条没人执行的架构规则，等于一条不存在的规则——今晚已经因为"结构建完、没人接"吃过五次亏。
test('the architecture gates pass on the current tree', () => {
  const root = resolve(process.cwd())
  const run = spawnSync(process.execPath, ['scripts/arch-gates.mjs', '--json'], { cwd: root, encoding: 'utf8' })
  const output = `${run.stdout}${run.stderr}`
  assert.equal(run.status, 0, `architecture gates failed:\n${output}`)
  const results = JSON.parse(run.stdout) as { name: string; ok: boolean; detail: string }[]
  assert.ok(results.length >= 3, 'expected the gate script to report every gate it ran')
  assert.ok(results.every((r) => r.ok), output)
})

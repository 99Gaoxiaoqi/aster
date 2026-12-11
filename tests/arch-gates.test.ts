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

// 类型检查是"能不能合"的一部分，而不是另一个人的事：`npm run build` 走 esbuild，不做类型检查，
// 所以一个 TS2379 可以在 build 0、套件全绿的情况下留在 main 上（真发生过一次，2026-12-12）。
test('the tree typechecks', () => {
  const root = resolve(process.cwd())
  for (const project of ['tsconfig.node.json', 'tsconfig.web.json']) {
    const run = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', project, '--noEmit'], {
      cwd: root,
      encoding: 'utf8'
    })
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
    assert.equal(run.status, 0, `${project} has type errors:\n${output}`)
  }
})

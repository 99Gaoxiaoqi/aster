import assert from 'node:assert/strict'
import test from 'node:test'
import { runDelegate, runSkillReplay, type DelegatePort, type ReplayPort } from '../src/agent/tools/impl/delegate'
import type { ToolFunction } from '../src/agent/tools/definitions'

/**
 * 这两个函数在搬出 `agent/index.ts` 之前**没有行为测试**：`#106` 刀 3 的席位把
 * `parseSkill(await port.readSkill(name))` 改成 `null`，16 个文件 79 条断言全绿。
 *
 * 端口让它们可测了，而这个文件要守住两件不同的事：
 *   ① 回放把"录下来的步骤"变成真正的 act/navigate 调用（不是重新实现一套规则）
 *   ② 子代理**只能拿到分发器给它的那几个工具**——这条以前只写在注释里
 */

const tool = (name: string): ToolFunction => ({
  name,
  description: `Does the ${name} thing, with enough words to look real.`,
  parameters: { type: 'object', properties: {}, additionalProperties: false }
})

/**
 * A saved skill in the shape `parseSkill` reads: a `## Replay` heading and a fenced json array of
 * recorded steps. 我第一版按 ```steps 写，那是我想象的格式 —— parseSkill 找的是 ```json。
 */
const skillWithSteps = (steps: readonly unknown[]): string =>
  `# Demo\n\nDoes something.\n\n## Replay\n\n\`\`\`json\n${JSON.stringify(steps, null, 2)}\n\`\`\`\n`

test('replay_skill turns recorded steps into real dispatches, not a second rule set', async () => {
  const calls: Array<{ method: string; args: unknown }> = []
  const port: ReplayPort = {
    readSkill: async () =>
      skillWithSteps([
        { action: 'go', url: 'https://example.com' },
        { action: 'click', target: { tag: 'button', name: 'Submit' } }
      ]),
    browserCall: async (method, args) => {
      calls.push({ method, args })
      if (method === 'open_tab') return { id: 7, url: 'https://example.com' }
      if (method === 'observe') return { nodes: [{ ref: 'r1', role: 'button', name: 'Submit' }] }
      if (method === 'act') return { effect: 'changed', delivery: 'dispatched', controlState: 'verified' }
      return { url: 'https://example.com' }
    }
  }
  await runSkillReplay({ name: 'demo' }, port)
  const methods = calls.map((c) => c.method)
  // 第一个 go 步开一个 agent tab；之后的 click 必须走 observe → act，而不是直接点。
  assert.ok(methods.includes('open_tab'), `expected the go step to open a tab, got ${methods.join(', ')}`)
  assert.ok(methods.includes('observe'), 'a click must observe first: the ref comes from the page')
  assert.ok(methods.includes('act'), 'and then act on that ref')
  assert.ok(methods.indexOf('observe') < methods.indexOf('act'), 'observe comes before act, or the ref is stale')
})

test('replay_skill refuses a skill with no replay block instead of doing nothing', async () => {
  const port: ReplayPort = { readSkill: async () => '# Demo\n\nJust prose, no replay block.\n', browserCall: async () => null }
  await assert.rejects(runSkillReplay({ name: 'demo' }, port), /no replay block/, 'silence would look like success')
})

test('a helper only reaches the tools the dispatcher hands it', async () => {
  // 这条以前只是注释："子代理能碰到哪些工具由分发器决定"。端口让它变成断言：
  // 给假分发器记录被调用的名字，再看 runDelegate 传给 runSubagents 的工具表。
  const seen: string[] = []
  let offeredToHelpers: string[] = []
  const port: DelegatePort = {
    offeredTools: () => [tool('fetch_page'), tool('open_tab'), tool('delegate'), tool('media')],
    executeTool: async (name) => {
      seen.push(name)
      return { content: 'ok' }
    },
    engineCatalog: () => [{ id: 'direct', name: 'Direct', models: [{ id: 'm1', name: 'M1' }] }] as never,
    selection: () => ({ engineId: 'direct', model: 'm1' }) as never,
    subagentModel: () => null,
    engines: () => new Map([['direct', { completeTurn: async () => ({ text: 'done' }) }]]) as never,
    runSubagents: async (deps) => {
      offeredToHelpers = (deps.tools ?? []).map((t: { name: string }) => t.name)
      // 模拟一个 helper 去调用一个它不该有的工具：分发器（这里是 executeTool 的假实现）会拒绝。
      await deps.execute('fetch_page', { url: 'https://example.com' }, undefined as never, 0)
      return { text: 'helper answer', subagents: [] }
    }
  }
  await runDelegate({ tasks: [{ name: 'one', prompt: 'do it' }] }, undefined, port)
  assert.deepEqual(offeredToHelpers.sort(), ['fetch_page', 'open_tab'], `HELPER_TOOLS must filter the table, got ${offeredToHelpers.join(', ')}`)
  assert.ok(!offeredToHelpers.includes('delegate'), 'a helper must not be able to delegate again')
  assert.ok(!offeredToHelpers.includes('media'), 'and must not download media')
  assert.deepEqual(seen, ['fetch_page'], 'the helper call went through the injected dispatcher, not around it')
})

test('delegate refuses an empty task list instead of spawning nothing', async () => {
  const port = {} as DelegatePort
  await assert.rejects(runDelegate({ tasks: [] }, undefined, port), /at least one task/, 'an empty delegate is a silent no-op')
})
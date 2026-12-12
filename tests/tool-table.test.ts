import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { TOOL_FUNCTIONS } from '../src/agent/tools/definitions'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())

/**
 * 工具描述是模型唯一会读的东西：改一个字就改了模型行为，而改一行代码会被 review 看到，改一个形容词
 * 不会。这张表是搬动（#106）之前从 `agent/index.ts` 里逐字节取出来的样子，之后每一刀都与它比。
 *
 * 为什么要 fixture 而不是"搬前搬后各序列化一次"：`agent/index.ts` 是 utility process 的入口，
 * 一 import 就 throw（没有 parentPort），所以"搬前"那个状态在运行时**取不到**。取不到就把取不到
 * 的东西固化成文件 —— 判据从承诺变成仪器。
 */
const serialise = (): string =>
  `${JSON.stringify(
    TOOL_FUNCTIONS.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })),
    null,
    2
  )}\n`

test('the tool table still matches the frozen fixture, byte for byte', () => {
  // 换行归一：这个 fixture 是 LF 写的，而仓库在 Windows 检出时可能变成 CRLF。
  // 让"逐字节"只关于名字、描述与 schema，不关于检出机器的行尾 —— 行尾不是模型读的东西。
  const frozen = readFileSync(join(ROOT, 'tests', 'fixtures', 'tool-table.json'), 'utf8').replace(/\r\n/g, '\n')
  assert.equal(serialise(), frozen, 'a tool name, description or schema changed - the model reads these, not the code')
})

test('every tool carries the three fields a model needs, and names are unique', () => {
  assert.ok(TOOL_FUNCTIONS.length > 0, 'an empty table would pass the fixture check if the fixture were empty too')
  const names = new Set<string>()
  for (const tool of TOOL_FUNCTIONS) {
    assert.ok(tool.name.length > 0, 'a tool without a name cannot be called')
    assert.ok(tool.description.length > 20, `${tool.name} has no description worth reading`)
    assert.equal(tool.parameters.type, 'object', `${tool.name} must take an object`)
    assert.ok(!names.has(tool.name), `${tool.name} is defined twice`)
    names.add(tool.name)
  }
})
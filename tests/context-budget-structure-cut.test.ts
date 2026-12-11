import assert from 'node:assert/strict'
import test from 'node:test'
import {
  fitToBudget,
  MAX_STRUCTURED_RESULT_CHARS,
  MAX_TOOL_RESULT_CHARS,
  MAX_TRANSCRIPT_CHARS,
  ROUND_BUDGET_WARNING,
  structureCut,
  type WireMessageLike
} from '../src/agent/context-budget'
import { DOM_DEFAULT_LIMIT } from '../src/main/interaction/session'

/** 一条像 observe 结果的工具消息：nodes 数组里每条带 ref，外加 lines 与分页字段。 */
const observeLike = (count: number): string => {
  const nodes = Array.from({ length: count }, (_, index) => ({
    ref: `r${index}`,
    name: `Control number ${index} with a reasonably long label`,
    role: 'button',
    tag: 'button',
    state: ['enabled'] as string[],
    disabled: false
  }))
  return JSON.stringify({
    tabId: 1,
    url: 'https://example.test/',
    title: 'fixture',
    generation: 0,
    lines: nodes.map((node) => `${node.ref} ${node.role} "${node.name}"`),
    nodes,
    complete: true,
    next: null,
    total: count,
    warnings: []
  })
}

test('B1: a cut result still parses, and says the round budget cut it', () => {
  const original = observeLike(200)
  assert.ok(original.length > MAX_TOOL_RESULT_CHARS * 10, 'the fixture has to be far over the ceiling or this proves nothing')

  const cut = structureCut(original, MAX_STRUCTURED_RESULT_CHARS)
  assert.notEqual(cut, null, 'a JSON object with a big array is exactly the shape this is for')
  assert.equal(cut?.truncated, true)

  // 判据不是"长度 < 800"（那个永远为真、也永远不说明可用），而是"切完还是一条合法结果"。
  const parsed = JSON.parse((cut as { content: string }).content) as {
    nodes: unknown[]
    complete: boolean
    next?: unknown
    budgetExceeded?: boolean
    warnings: string[]
    total: number
  }
  assert.equal(parsed.complete, false)
  assert.equal(parsed.budgetExceeded, true)
  assert.equal(Object.hasOwn(parsed, 'next'), false)
  assert.ok(parsed.warnings.includes(ROUND_BUDGET_WARNING))
  assert.ok(parsed.nodes.length > 0)
  assert.ok((cut as { content: string }).content.length <= MAX_STRUCTURED_RESULT_CHARS, `the result must fit the structured ceiling; got ${(cut as { content: string }).content.length}`)
  // 外层字段还在：模型靠 total 知道一共有多少，靠 url/title 知道这是哪个页面。
  assert.equal(parsed.total, 200)
})

test('B2: a budget cut keeps a prefix and never advertises a next page', () => {
  const original = observeLike(200)
  const cut = JSON.parse((structureCut(original, MAX_STRUCTURED_RESULT_CHARS) as { content: string }).content) as {
    nodes: { ref: string }[]
    next?: unknown
  }
  const whole = JSON.parse(original) as { nodes: { ref: string }[] }
  assert.equal(Object.hasOwn(cut, 'next'), false)
  assert.deepEqual(cut.nodes.map((node) => node.ref), whole.nodes.slice(0, cut.nodes.length).map((node) => node.ref))
})

test('B3: a result that fits is not rewritten, and never carries next', () => {
  // 空白压缩是唯一允许的变化：它让结果更小且不改变任何字段的值。
  const padded = JSON.stringify({ nodes: [{ ref: 'r0' }], complete: true, next: null }, null, 2)
  const compact = structureCut(padded, MAX_STRUCTURED_RESULT_CHARS)
  assert.equal(compact?.content, JSON.stringify(JSON.parse(padded)))
  assert.equal(compact?.truncated, false, 'compact is not a cut: no field was dropped')
  const parsed = JSON.parse((compact as { content: string }).content) as { complete: boolean; next: unknown }
  assert.equal(parsed.complete, true, 'nothing was dropped, so complete must stay true')
  assert.equal(parsed.next, null, 'an unconditional next makes the model fetch a page that does not exist')
})

test('B5: one item too big still yields one item, never zero', () => {
  // 单条 12,000 字符（超过 9,500 的结构化上限）：装不下，但给 0 条等于一个 ref 都不给。
  const original = JSON.stringify({ nodes: [{ ref: 'r0', name: 'x'.repeat(12000) }], complete: true, next: null })
  const cut = (structureCut(original, MAX_STRUCTURED_RESULT_CHARS) as { content: string }).content
  const parsed = JSON.parse(cut) as { nodes: { ref: string; name: string }[]; next?: unknown; budgetExceeded: boolean }
  assert.equal(parsed.nodes.length, 1, 'dropping the only item would leave no usable ref')
  assert.equal(Object.hasOwn(parsed, 'next'), false)
  assert.equal(parsed.budgetExceeded, true)
  assert.ok(parsed.nodes[0].name.length < 12000, 'the long field is what gets shortened')
  assert.ok(cut.length <= MAX_STRUCTURED_RESULT_CHARS)
})

test('a plain-text tool result keeps the character cut, because there is no structure to keep', () => {
  assert.equal(structureCut('x'.repeat(5000), MAX_STRUCTURED_RESULT_CHARS), null)
  assert.equal(structureCut('not json at all', MAX_STRUCTURED_RESULT_CHARS), null)
  // 数组本身不是"对象 + 字段"的形状：调用方退回按字符切，行为与今天一致。
  assert.equal(structureCut(JSON.stringify([1, 2, 3]), MAX_STRUCTURED_RESULT_CHARS), null)
})

test('fitToBudget routes a JSON tool result through the structured cut', () => {
  const messages: WireMessageLike[] = [
    { role: 'user', content: 'look at the page' },
    { role: 'tool', content: observeLike(200) }
  ]
  const fitted = fitToBudget(messages, 1_000_000, MAX_TRANSCRIPT_CHARS)
  const tool = fitted.messages.find((message) => message.role === 'tool')
  assert.ok(tool !== undefined)
  // 字符切会让这里抛 SyntaxError；这条断言就是"切完还能用"。
  const parsed = JSON.parse(tool.content) as { nodes: unknown[]; complete: boolean }
  assert.equal(parsed.complete, false)
  assert.ok(parsed.nodes.length > 0)
  assert.ok(tool.content.length <= MAX_STRUCTURED_RESULT_CHARS, `structured cut overshot: ${tool.content.length}`)
})

test('the transcript budget itself is untouched by this card', () => {
  assert.equal(MAX_TRANSCRIPT_CHARS, 40_000)
  assert.equal(MAX_TOOL_RESULT_CHARS, 800)
})
test('B3 (small tools): list_requests-shaped results are handed through untouched', () => {
  // cut() 是所有工具共用的。list_requests / list_media 返回的小数组本来就在预算内，
  // 若截断逻辑顺手重排了它们，"未截断时逐字节相同"这条闸就只覆盖了 observe 一个样本。
  const small = JSON.stringify({
    tabId: 1,
    requests: [
      { id: '1', method: 'GET', url: 'https://example.test/a', status: 200 },
      { id: '2', method: 'POST', url: 'https://example.test/b', status: 204 }
    ],
    total: 2
  })
  assert.ok(small.length <= MAX_TOOL_RESULT_CHARS)
  const messages: WireMessageLike[] = [
    { role: 'user', content: 'what did the page ask for?' },
    { role: 'tool', content: small }
  ]
  // 预算给到很小，逼 fitToBudget 走压缩路径；这条结果自己没超 800，所以一个字节都不该动。
  const fitted = fitToBudget(messages, 1, MAX_TRANSCRIPT_CHARS)
  const tool = fitted.messages.find((message) => message.role === 'tool')
  assert.equal(tool?.content, small, 'a result under the ceiling must come back byte for byte')
})

test('a long field outside the array falls back to the character cut instead of returning something oversized', () => {
  // 超预算的是 message，不是数组：保住 1 条 ref 也装不下，那就没有"可用"可言。
  // 5,000 字符在 9,500 的结构化上限下装得下；要证"数组外有个更大的字段"，得超过上限本身。
  const original = JSON.stringify({ nodes: [{ ref: 'r0' }], message: 'x'.repeat(20000) })
  assert.equal(structureCut(original, MAX_STRUCTURED_RESULT_CHARS), null, 'returning an oversized result would be worse than cutting')
})
test('the round budget is the only thing allowed to touch a structured result', () => {
  // 分工：session 负责分页（它知道 limit / refs / generation），context-budget 只做轮预算的最后一道。
  // 这条闸钉的是：**没撞轮预算时，一个结构化结果必须逐字节原样过去**。
  // 注入：让 cut() 无条件走结构化（不看 beforeChars <= charBudget 那个早退）⇒ 这条红。
  const answer = observeLike(80)
  assert.ok(answer.length > MAX_STRUCTURED_RESULT_CHARS, 'the fixture must be big enough that an unconditional cut would rewrite it')
  const messages: WireMessageLike[] = [
    { role: 'user', content: 'look' },
    { role: 'tool', content: answer }
  ]
  const fitted = fitToBudget(messages, 1_000_000, MAX_TRANSCRIPT_CHARS)
  const tool = fitted.messages.find((message) => message.role === 'tool')
  assert.equal(tool?.content, answer, 'no round pressure means no rewrite: paging is session business')
  assert.equal(fitted.note.includes('截到'), false, 'and the note must not claim a cut that did not happen')
})

test('T2: a round-budget cut says the round is full, and never advertises a next page', () => {
  const messages: WireMessageLike[] = [
    { role: 'user', content: 'look at the page' },
    { role: 'tool', content: observeLike(200) }
  ]
  const fitted = fitToBudget(messages, 100, MAX_TRANSCRIPT_CHARS)
  const tool = fitted.messages.find((message) => message.role === 'tool')
  assert.ok(tool !== undefined)

  const parsed = JSON.parse(tool.content) as {
    nodes: unknown[]
    complete: boolean
    next?: unknown
    budgetExceeded?: boolean
    warnings: string[]
  }
  assert.equal(parsed.complete, false)
  assert.equal(parsed.budgetExceeded, true)
  assert.equal(Object.hasOwn(parsed, 'next'), false, 'next is pagination; a round-budget cut must not invent one')
  assert.ok(parsed.warnings.includes(ROUND_BUDGET_WARNING))
  assert.ok(parsed.nodes.length > 0)
  assert.ok(tool.content.length <= MAX_STRUCTURED_RESULT_CHARS)
  assert.match(fitted.note, /本轮预算不足/)
  assert.doesNotMatch(fitted.note, /截到 800 字符/, 'a structured budget cut is not a text cut to 800')
})

test('T3: a default DOM observe in an empty round is complete, one page, and untouched', () => {
  assert.equal(DOM_DEFAULT_LIMIT, 40)
  const answer = observeLike(DOM_DEFAULT_LIMIT)
  const messages: WireMessageLike[] = [
    { role: 'user', content: 'look at the page' },
    { role: 'tool', content: answer }
  ]
  const fitted = fitToBudget(messages, 1_000_000, MAX_TRANSCRIPT_CHARS)
  const tool = fitted.messages.find((message) => message.role === 'tool')

  assert.equal(tool?.content, answer)
  const parsed = JSON.parse(answer) as { complete: boolean; next: unknown }
  assert.equal(parsed.complete, true)
  assert.equal(parsed.next, null)
  assert.match(fitted.note, /没有省略/)
  assert.doesNotMatch(fitted.note, /裁剪|截到/)
})

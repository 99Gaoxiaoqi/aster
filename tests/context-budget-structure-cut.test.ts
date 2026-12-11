import assert from 'node:assert/strict'
import test from 'node:test'
import { fitToBudget, MAX_TOOL_RESULT_CHARS, MAX_TRANSCRIPT_CHARS, structureCut, type WireMessageLike } from '../src/agent/context-budget'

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

test('B1: a cut result still parses, and says how many it kept', () => {
  const original = observeLike(200)
  assert.ok(original.length > MAX_TOOL_RESULT_CHARS * 10, 'the fixture has to be far over the ceiling or this proves nothing')

  const cut = structureCut(original, MAX_TOOL_RESULT_CHARS)
  assert.notEqual(cut, null, 'a JSON object with a big array is exactly the shape this is for')

  // 判据不是"长度 < 800"（那个永远为真、也永远不说明可用），而是"切完还是一条合法结果"。
  const parsed = JSON.parse(cut as string) as { nodes: unknown[]; complete: boolean; next: number; total: number }
  assert.equal(parsed.complete, false)
  assert.equal(typeof parsed.next, 'number')
  assert.equal(parsed.nodes.length, parsed.next, 'next is the count kept, so page two starts where this one stopped')
  assert.ok((cut as string).length <= MAX_TOOL_RESULT_CHARS, `the result must fit the ceiling; got ${(cut as string).length}`)
  // 外层字段还在：模型靠 total 知道一共有多少，靠 url/title 知道这是哪个页面。
  assert.equal(parsed.total, 200)
})

test('B2: page two starts at next, and the two pages share no ref', () => {
  const original = observeLike(200)
  const cut = JSON.parse(structureCut(original, MAX_TOOL_RESULT_CHARS) as string) as { nodes: { ref: string }[]; next: number }
  const whole = JSON.parse(original) as { nodes: { ref: string }[] }
  const second = whole.nodes.slice(cut.next, cut.next + cut.nodes.length)
  const first = new Set(cut.nodes.map((node) => node.ref))
  assert.ok(second.length > 0, 'the fixture has to have a second page or this asserts nothing')
  for (const node of second) {
    assert.equal(first.has(node.ref), false, `${node.ref} appears on both pages; a model would re-act on it`)
  }
})

test('B3: a result that fits is not rewritten, and never carries next', () => {
  // 空白压缩是唯一允许的变化：它让结果更小且不改变任何字段的值。
  const padded = JSON.stringify({ nodes: [{ ref: 'r0' }], complete: true, next: null }, null, 2)
  const compact = structureCut(padded, MAX_TOOL_RESULT_CHARS)
  assert.equal(compact, JSON.stringify(JSON.parse(padded)))
  const parsed = JSON.parse(compact as string) as { complete: boolean; next: unknown }
  assert.equal(parsed.complete, true, 'nothing was dropped, so complete must stay true')
  assert.equal(parsed.next, null, 'an unconditional next makes the model fetch a page that does not exist')
})

test('B5: one item too big still yields one item, never zero', () => {
  // 单条 3,000 字符：装不下，但给 0 条等于 next 停在原地。
  const original = JSON.stringify({ nodes: [{ ref: 'r0', name: 'x'.repeat(3000) }], complete: true, next: null })
  const cut = structureCut(original, MAX_TOOL_RESULT_CHARS) as string
  const parsed = JSON.parse(cut) as { nodes: { ref: string; name: string }[]; next: number }
  assert.equal(parsed.nodes.length, 1, 'dropping the only item leaves next pointing at a page it already showed')
  assert.equal(parsed.next, 1)
  assert.ok(parsed.nodes[0].name.length < 3000, 'the long field is what gets shortened')
  assert.ok(cut.length <= MAX_TOOL_RESULT_CHARS)
})

test('a plain-text tool result keeps the character cut, because there is no structure to keep', () => {
  assert.equal(structureCut('x'.repeat(5000), MAX_TOOL_RESULT_CHARS), null)
  assert.equal(structureCut('not json at all', MAX_TOOL_RESULT_CHARS), null)
  // 数组本身不是"对象 + 字段"的形状：调用方退回按字符切，行为与今天一致。
  assert.equal(structureCut(JSON.stringify([1, 2, 3]), MAX_TOOL_RESULT_CHARS), null)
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
  assert.ok(tool.content.length <= MAX_TOOL_RESULT_CHARS + 200, `structured cut overshot: ${tool.content.length}`)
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
  const original = JSON.stringify({ nodes: [{ ref: 'r0' }], message: 'x'.repeat(5000) })
  assert.equal(structureCut(original, MAX_TOOL_RESULT_CHARS), null, 'returning an oversized result would be worse than cutting')
})
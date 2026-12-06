/**
 * @kind detection
 *
 * The in-page translator's decisions that do not need a window: how inline structure travels as
 * markers, how an answer is mapped back to the exact text nodes, how blocks are batched, how a model's
 * answer is read without inventing missing translations, and which sites a rule covers.
 *
 * The DOM half is deliberately not here: it is asserted in a real page during the CDP check, because a
 * fake DOM would only test the fake.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  batchBlocks,
  buildBlockSource,
  declaredLanguage,
  detectDocumentLanguage,
  languageIsTarget,
  normalizeSiteEntry,
  normalizeSiteList,
  pageTranslatePrompt,
  parseBatchAnswer,
  siteMatches,
  siteOfUrl,
  writebackPlan,
  type BlockItem
} from '../src/main/page-translate-model.js'

const paragraph: BlockItem[] = [
  { kind: 'text', path: [0], text: 'Hello ' },
  { kind: 'open', path: [1], tag: 'strong' },
  { kind: 'text', path: [1, 0], text: 'world' },
  { kind: 'close', path: [1], tag: 'strong' },
  { kind: 'text', path: [2], text: ', see ' },
  { kind: 'open', path: [3], tag: 'a' },
  { kind: 'text', path: [3, 0], text: 'this page' },
  { kind: 'close', path: [3], tag: 'a' },
  { kind: 'atom', path: [4], tag: 'IMG' }
]

test('inline structure travels as markers and keeps its text count', () => {
  const source = buildBlockSource(paragraph)
  assert.equal(source.textCount, 4)
  assert.ok(source.source.startsWith('Hello ⟦a0⟧world⟦/a0⟧'))
  assert.ok(source.source.includes('⟦a1⟧this page⟦/a1⟧'))
  assert.ok(source.source.endsWith('⟦n0⟧'))
})

test('an answer with matching markers lands in the exact text nodes', () => {
  const plan = writebackPlan(paragraph, '你好 ⟦a0⟧世界⟦/a0⟧，看 ⟦a1⟧这一页⟦/a1⟧⟦n0⟧')
  assert.ok(plan !== null)
  assert.equal(plan.complete, true)
  assert.deepEqual(plan.replacements, [
    { path: [0], text: '你好 ' },
    { path: [1, 0], text: '世界' },
    { path: [2], text: '，看 ' },
    { path: [3, 0], text: '这一页' }
  ])
})

test('a whitespace-only node between inline elements is not mistaken for a missing translation', () => {
  const items: BlockItem[] = [
    { kind: 'open', path: [0], tag: 'b' },
    { kind: 'text', path: [0, 0], text: 'One' },
    { kind: 'close', path: [0], tag: 'b' },
    { kind: 'text', path: [1], text: ' ' },
    { kind: 'open', path: [2], tag: 'i' },
    { kind: 'text', path: [2, 0], text: 'two' },
    { kind: 'close', path: [2], tag: 'i' }
  ]
  // The model keeps the markers but drops the space-only node between them.
  const plan = writebackPlan(items, '⟦a0⟧一⟦/a0⟧⟦a1⟧二⟦/a1⟧')
  assert.ok(plan !== null)
  assert.equal(plan.complete, true)
  assert.deepEqual(plan.replacements, [
    { path: [0, 0], text: '一' },
    { path: [2, 0], text: '二' }
  ])
})

test('lost markers still translate the block, consolidated and reported incomplete', () => {
  const plan = writebackPlan(paragraph, '你好，世界，看这一页')
  assert.ok(plan !== null)
  assert.equal(plan.complete, false)
  assert.equal(plan.replacements[0]?.text, '你好，世界，看这一页')
  // The linked and bold runs are blanked, not left half in the original language.
  assert.equal(plan.replacements[1]?.text, '')
  assert.equal(plan.replacements[3]?.text, '')
})

test('an empty answer or a block of only atoms has nothing to write', () => {
  assert.equal(writebackPlan(paragraph, '   '), null)
  assert.equal(writebackPlan([{ kind: 'atom', path: [0], tag: 'IMG' }], 'x'), null)
})

test('batches respect both the character and item limits', () => {
  const blocks = Array.from({ length: 10 }, (_, index) => ({
    id: String(index),
    source: 'x'.repeat(100)
  }))
  const byChars = batchBlocks(blocks, 250, 8)
  assert.deepEqual(byChars.map((batch) => batch.length), [2, 2, 2, 2, 2])
  const byItems = batchBlocks(blocks, 10_000, 3)
  assert.deepEqual(byItems.map((batch) => batch.length), [3, 3, 3, 1])
  // An oversized block is not dropped or split mid-text; it travels alone.
  const oversized = batchBlocks([{ id: 'a', source: 'x'.repeat(5000) }, { id: 'b', source: 'y' }], 1000, 8)
  assert.deepEqual(oversized.map((batch) => batch.map((block) => block.id)), [['a'], ['b']])
})

test('the prompt fences each block with its index and states the marker rule', () => {
  const prompt = pageTranslatePrompt(['one', 'two'], '中文')
  assert.ok(prompt.includes('[1]\none'))
  assert.ok(prompt.includes('[2]\ntwo'))
  assert.ok(prompt.includes('JSON'))
  assert.ok(prompt.includes('⟦a0⟧'))
})

test('a fenced, bare or wrapped JSON array is read with missing entries kept null', () => {
  assert.deepEqual(parseBatchAnswer('```json\n["一","二"]\n```', 2), { texts: ['一', '二'], ok: true })
  assert.deepEqual(parseBatchAnswer('["一"]', 2), { texts: ['一', null], ok: true })
  assert.deepEqual(parseBatchAnswer('{"translations":["一","二","三"]}', 2), { texts: ['一', '二'], ok: true })
  assert.deepEqual(parseBatchAnswer('here: ["一", null]', 2), { texts: ['一', null], ok: true })
})

test('an answer that is not a translatable array fails instead of becoming an empty translation', () => {
  const failed = parseBatchAnswer('I cannot translate this.', 2)
  assert.equal(failed.ok, false)
  assert.deepEqual(failed.texts, [null, null])
  // One block is unambiguous: the whole answer is its translation.
  assert.deepEqual(parseBatchAnswer('你好', 1), { texts: ['你好'], ok: true })
})

test('a site is derived without www or port, and a subdomain matches its parent', () => {
  assert.equal(siteOfUrl('https://www.example.co.uk:8443/a/b'), 'example.co.uk')
  assert.equal(siteOfUrl('http://localhost:5173/'), 'localhost')
  assert.equal(siteOfUrl('not a url'), null)
  assert.equal(normalizeSiteEntry('News.Example.com/path'), 'example.com')
  assert.equal(siteMatches('news.example.com', ['example.com']), true)
  assert.equal(siteMatches('notexample.com', ['example.com']), false)
  assert.deepEqual(normalizeSiteList(['Example.com', 'example.com', 'https://news.example.com']), [
    'example.com'
  ])
})

test('the page sample decides the language, and a declaration answers a textless page', () => {
  assert.equal(detectDocumentLanguage('这是一个中文页面，内容足够长。', 'en'), 'zh')
  assert.equal(detectDocumentLanguage('This is an English page with enough words.', 'zh-CN'), 'en')
  assert.equal(detectDocumentLanguage('', 'zh-CN'), 'zh')
  assert.equal(detectDocumentLanguage('12345', 'en-US'), 'en')
  assert.equal(declaredLanguage('ja-JP'), 'ja')
  assert.equal(declaredLanguage('fr'), 'other')
  assert.equal(languageIsTarget('zh', '中文'), true)
  assert.equal(languageIsTarget('zh', '英文'), false)
})

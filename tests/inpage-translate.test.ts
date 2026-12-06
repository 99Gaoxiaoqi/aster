/**
 * @kind regression
 *
 * The in-page translator's decisions that can be wrong without a browser: which frames it touches,
 * which site a rule names, and whether a block's formatting survives a model round trip.
 *
 * The formatting tests are the ones that matter most. A translation that opens a link around the rest
 * of the page, or drops half a paragraph at a split, is worse than no translation: the page reads as
 * broken rather than foreign.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MAX_INPAGE_BLOCK_CHARS,
  isTranslatableFrame,
  normalizeSites,
  progressText,
  ruleForSite,
  sanitizeMarked,
  siteKey,
  splitMarked,
  worthSending
} from '../src/shared/inpage-translate.js'
import { requestBlock, requestTranslation, type TranslationFetch } from '../src/main/translate.js'

const words = (marked: string): string => marked.replace(/⟦\/?a?\d+⟧/g, '').replace(/\s+/g, ' ').trim()

test('only http(s) frames are translated', () => {
  for (const url of ['https://example.test/article', 'http://localhost:3000/']) {
    assert.equal(isTranslatableFrame(url), true, url)
  }
  for (const url of ['', 'about:blank', 'aster://history', 'chrome-extension://abc/x.html', 'file:///a.html', 'view-source:https://a.test/']) {
    assert.equal(isTranslatableFrame(url), false, url)
  }
})

test('a site is its registrable domain, with the narrow fallback never widening it', () => {
  assert.equal(siteKey('https://www.zhihu.com/question/1'), 'zhihu.com')
  assert.equal(siteKey('https://news.bbc.co.uk/story'), 'bbc.co.uk')
  assert.equal(siteKey('http://localhost:3000/x'), 'localhost')
  assert.equal(siteKey('http://127.0.0.1:8080/page'), '127.0.0.1')
  assert.equal(siteKey('https://sub.example.test/'), 'example.test')
  assert.equal(siteKey('not a url'), '')
  assert.equal(siteKey(''), '')
})

test('never wins over always when a file lists a site twice', () => {
  const rules = { always: ['example.com'], never: ['example.com'] }
  assert.equal(ruleForSite('https://example.com/a', rules), 'never')
  assert.equal(ruleForSite('https://example.com/a', { always: ['example.com'], never: [] }), 'always')
  assert.equal(ruleForSite('https://other.test/', rules), null)
})

test('stored site lists drop nonsense and duplicates', () => {
  assert.deepEqual(normalizeSites(['Example.com', 'https://www.example.com/x', 'bad host', 3, 'example.com']), ['example.com'])
  assert.deepEqual(normalizeSites('nope'), [])
})

test('punctuation and number-only blocks are not worth a request; a label still is', () => {
  assert.equal(worthSending('2026-12-06'), false)
  assert.equal(worthSending('— →'), false)
  assert.equal(worthSending('Open'), true)
  assert.equal(worthSending('A sentence with words.'), true)
})

test('a model answer with broken markers is repaired rather than trusted', () => {
  const caps = { links: 2, atoms: 1 }
  // A close with nothing open, and an index that does not exist, both disappear; the words stay.
  assert.equal(sanitizeMarked('hello ⟦/a1⟧ world ⟦a9⟧x⟦/a9⟧', caps), 'hello  world x')
  // An unclosed element is closed at the end, so it cannot swallow the rest of the page.
  assert.equal(sanitizeMarked('⟦a1⟧linked', caps), '⟦a1⟧linked⟦/a1⟧')
  // Nested pairs keep their order.
  assert.equal(sanitizeMarked('⟦a1⟧a ⟦a2⟧b⟦/a2⟧ c⟦/a1⟧', caps), '⟦a1⟧a ⟦a2⟧b⟦/a2⟧ c⟦/a1⟧')
  // A repeated open of one index is not a second link.
  assert.equal(sanitizeMarked('⟦a1⟧a⟦a1⟧b⟦/a1⟧', caps), '⟦a1⟧ab⟦/a1⟧')
})

test('a long marked block splits into balanced pieces, and no word is lost', () => {
  const source = `⟦a1⟧${'word '.repeat(40)}⟦/a1⟧ tail ${'more '.repeat(30)}`
  const parts = splitMarked(source, 80)
  assert.ok(parts.length > 1, 'a block over the limit was not split')
  for (const part of parts) {
    const opens = (part.match(/⟦a\d+⟧/g) ?? []).length
    const closes = (part.match(/⟦\/a\d+⟧/g) ?? []).length
    assert.equal(opens, closes, `unbalanced markers in part: ${part.slice(0, 60)}`)
  }
  assert.equal(parts.map(words).join(' '), words(source), 'the split lost or duplicated words')
})

test('a split waits for an open link to close rather than breaking it', () => {
  const link = `⟦a1⟧${'x'.repeat(200)}⟦/a1⟧`
  const parts = splitMarked(`${link} ${'y '.repeat(50)}`, 50)
  assert.equal(parts[0], link, 'the cut landed inside the open link')
  assert.equal(words(parts.join(' ')), words(`${link} ${'y '.repeat(50)}`))
})

test('a block just under the limit is one request', () => {
  const source = 'z'.repeat(MAX_INPAGE_BLOCK_CHARS - 1)
  assert.deepEqual(splitMarked(source), [source])
})

test('the overlay says what happened, including failures', () => {
  assert.match(progressText({ done: 2, total: 5, failed: 0, running: true }, 'zh-CN'), /2\/5/)
  assert.match(progressText({ done: 5, total: 5, failed: 1, running: false }, 'en'), /1 failed/)
  assert.match(progressText({ done: 5, total: 5, failed: 1, running: false }, 'zh-CN'), /1 段失败/)
})

const fakeFetch = (
  answer: (url: string, body: string) => { ok: boolean; status: number; text?: string; json?: unknown }
): TranslationFetch => async (_url, init) => {
  const result = answer(_url, init.body)
  return {
    ok: result.ok,
    status: result.status,
    text: async () => result.text ?? '',
    json: async () => result.json
  }
}

test('a provider error is a sentence, and a 200 with no answer is not a translation', async () => {
  const http = await requestTranslation(
    fakeFetch(() => ({ ok: false, status: 429, text: 'slow down' })),
    { baseUrl: 'https://provider.test/v1', apiKey: 'k', protocol: 'openai-chat' },
    'm',
    'hello',
    '中文',
    'no answer'
  )
  assert.equal(http.translated, undefined)
  assert.match(http.error ?? '', /429.*slow down/)

  const empty = await requestTranslation(
    fakeFetch(() => ({ ok: true, status: 200, json: { choices: [] } })),
    { baseUrl: 'https://provider.test/v1', apiKey: 'k', protocol: 'openai-chat' },
    'm',
    'hello',
    '中文',
    'no answer'
  )
  assert.equal(empty.translated, undefined)
  assert.equal(empty.error, 'no answer')
})

test('the configured model is tried before the conversation model, per block', async () => {
  const asked: string[] = []
  const fetch: TranslationFetch = async (_url, init) => {
    const body = JSON.parse(init.body) as { model: string }
    asked.push(body.model)
    if (body.model === 'small') return { ok: false, status: 500, text: async () => 'down', json: async () => null }
    return { ok: true, status: 200, text: async () => '', json: async () => ({ choices: [{ message: { content: '译文' } }] }) }
  }
  const outcome = await requestBlock(
    fetch,
    { baseUrl: 'https://provider.test/v1', apiKey: 'k', protocol: 'openai-chat' },
    ['small', 'big'],
    'hello world',
    '中文',
    'no answer'
  )
  assert.equal(outcome.translated, '译文')
  assert.deepEqual(asked, ['small', 'big'])
})

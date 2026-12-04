/**
 * @kind detection
 *
 * The decisions translation makes before and after a request: whether the text is already in the
 * target language, which model is tried first when the configured one fails, whether the selection
 * bar's button carries the text it was drawn over, and whether the generated page speaks the
 * interface language it was asked for.
 *
 * These are unit tests on purpose. The network half is a provider call that no test can own; what can
 * be wrong without one is all of the above, and each of them fails visibly on screen: a page that
 * translates Chinese into Chinese, a Turkish selection in an English window, a "try again" link to
 * nowhere, or a translation that silently used a model the settings page does not name.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  alreadyInTarget,
  detectLanguage,
  selectionProblem,
  translateIntoFor,
  translationModels
} from '../src/main/translate.js'
import { renderTranslatePage } from '../src/main/translate-page.js'
import { placeOf, selectionEventOf } from '../src/shared/selection-protocol.js'

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)

const CJK = /[\u4e00-\u9fff]/

test('the script is read from the text, not guessed from a locale', () => {
  assert.equal(detectLanguage('这是一个中文句子，用来测试语言判断。'), 'zh')
  assert.equal(detectLanguage('これは日本語の文章です。'), 'ja', 'kana wins over the Han characters Japanese also uses')
  assert.equal(detectLanguage('이것은 한국어 문장입니다.'), 'ko')
  assert.equal(detectLanguage('This is a short English sentence that should be detected.'), 'en')
  assert.equal(detectLanguage('Bonjour, ceci est un texte en français.'), 'other', 'Latin letters alone are not English')
  assert.equal(
    detectLanguage('这是一个包含 English 单词的中文句子，中文占多数。'),
    'zh',
    'the dominant script decides a mixed run'
  )
  assert.equal(detectLanguage('12345 — !!!'), 'other')
  assert.equal(detectLanguage(''), 'other')
})

test('the target follows the language the interface is drawn in', () => {
  assert.equal(translateIntoFor('zh-CN'), '中文')
  assert.equal(translateIntoFor('en'), '英文')
})

test('only the two cases that can be decided honestly are skipped', () => {
  assert.equal(alreadyInTarget('这是中文。', '中文'), true)
  assert.equal(alreadyInTarget('This is an English sentence, and it is already English.', '英文'), true)
  assert.equal(alreadyInTarget('This is an English sentence, and it is already English.', '中文'), false)
  assert.equal(alreadyInTarget('这是中文。', '英文'), false)
  assert.equal(alreadyInTarget('Bonjour tout le monde, ceci est un test.', '英文'), false, 'unknown Latin is translated, not assumed')
  assert.equal(
    alreadyInTarget('This domain is for documentation. 该域名仅用于文档示例。', '英文'),
    false,
    'one Chinese sentence makes the page not-already-English, even when Latin letters dominate'
  )
  assert.equal(alreadyInTarget('This domain is for documentation, and nothing else.', '英文'), true)
})

test('the configured model is tried first, then the conversation model, never the same twice', () => {
  assert.deepEqual(translationModels({ engineId: 'pi', model: 'small' }, 'big'), ['small', 'big'])
  assert.deepEqual(translationModels({ engineId: '', model: '' }, 'big'), ['big'], 'following the conversation is one attempt')
  assert.deepEqual(translationModels({ engineId: 'pi', model: 'big' }, 'big'), ['big'])
  assert.deepEqual(translationModels({ engineId: 'pi', model: 'small' }, ''), ['small'])
  assert.deepEqual(translationModels(undefined, 'big'), ['big'])
  // A half choice would run an engine's default model, which is the invisible behaviour the Models
  // section exists to make explicit.
  assert.deepEqual(translationModels({ engineId: 'pi', model: '' }, 'big'), ['big'])
})

test('a refusal is worded by the page language, placeholders included', () => {
  const labels = { empty: 'Pick some text first', tooLong: '{length} is over {max}' }
  assert.equal(selectionProblem('   ', 10, labels), 'Pick some text first')
  assert.equal(selectionProblem('x'.repeat(11), 10, labels), '11 is over 10')
  // The default still speaks Chinese, which is what the existing command path calls.
  assert.equal(selectionProblem(''), '先选中一段文字')
})

test('a bar action carries the text it was drawn over', () => {
  const placement = placeOf({
    kind: 'place',
    x: 1,
    y: 2,
    actions: [{ id: 'translate', label: 'Translate', text: 'hello' }, { id: 'copy', label: 'Copy' }]
  })
  assert.equal(placement?.actions[0]?.text, 'hello')
  assert.equal(placement?.actions[1]?.text, undefined, 'a button without text stays without text')
})

test('the eye button is accepted without a selection, and copy is not', () => {
  const hide = selectionEventOf({ kind: 'action', action: 'hide-site' })
  assert.equal(hide?.kind === 'action' ? hide.action : null, 'hide-site')
  assert.equal(selectionEventOf({ kind: 'action', action: 'copy', text: '' }), null)
  assert.equal(selectionEventOf({ kind: 'action', action: 'translate', text: ' ' }), null)
})

test('the generated page speaks the interface language and links the retry', () => {
  const english = renderTranslatePage({
    state: 'error',
    reason: 'HTTP 404: model not found',
    retryHref: 'aster://translate?page=1&x="<',
    escape,
    style: '',
    lang: 'en'
  })
  assert.match(english, /<html lang="en">/)
  assert.ok(!CJK.test(english), 'an English window got a Chinese translation page')
  assert.match(english, /Try again/)
  assert.match(english, /href="aster:\/\/translate\?page=1&amp;x=&quot;&lt;"/, 'the retry link is escaped, not pasted')
  assert.match(english, /HTTP 404: model not found/)

  const chinese = renderTranslatePage({
    state: 'error',
    reason: '失败',
    retryHref: 'aster://translate?page=1',
    escape,
    style: '',
    lang: 'zh-CN'
  })
  assert.match(chinese, /<html lang="zh-CN">/)
  assert.match(chinese, /重试/)
})

test('a result says when it was not the configured model’s answer', () => {
  const html = renderTranslatePage({
    state: 'done',
    translated: '你好',
    note: 'The configured translation model did not answer, so the conversation model was used.',
    escape,
    style: '',
    lang: 'en'
  })
  assert.match(html, /class="note"/)
  assert.match(html, /conversation model/)
  assert.match(html, /<html lang="en">/)
  assert.match(html, /<h1>Translation<\/h1>/, 'the page chrome is English; the translated body may be any language')
})

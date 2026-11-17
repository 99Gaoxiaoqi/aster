/**
 * @kind detection
 *
 * Reading mode, up to the point where it has to touch a page.
 *
 * The extractor itself runs inside a live document and cannot be exercised here; what can be is
 * everything around it, which is where the failure modes that look like bugs live: a page with no
 * article has to produce a sentence, the output has to be escaped, and headings have to come out as
 * headings rather than as hashes in a paragraph.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EXTRACT_SCRIPT,
  MAX_READER_CHARS,
  MIN_READER_CHARS,
  escapeHtml,
  readable,
  renderReaderNotice,
  renderReaderPage
} from '../src/main/reader.js'

test('the extractor is a script a page can actually run', () => {
  // It is a string handed to executeJavaScript, so a syntax error in it is a runtime failure with no
  // test, no type, and no stack that points here. Compiling it is the cheapest possible check.
  assert.doesNotThrow(() => new Function(`return ${EXTRACT_SCRIPT}`), 'the extraction script does not compile')
  assert.match(EXTRACT_SCRIPT, /querySelectorAll/, 'the script does not look at the document at all')
})

test('a page with no article produces a sentence, not an empty reader', () => {
  const short = readable({ title: 'x', text: 'too short' })
  assert.equal(short.ok, false)
  assert.match(short.ok === false ? short.reason : '', /太短/)
  assert.match(short.ok === false ? short.reason : '', new RegExp(String(MIN_READER_CHARS)))

  for (const shape of [null, 'text', {}, { text: 42 }]) {
    assert.equal(readable(shape).ok, false, `accepted ${JSON.stringify(shape)}`)
  }
})

test('a real article comes back trimmed, with a title and a byline', () => {
  const long = '正文第一段。'.repeat(80)
  const result = readable({ title: '  标题  ', byline: ' 某人 ', text: `  ${long}  ` })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.value.title, '标题')
    assert.equal(result.value.byline, '某人')
    assert.equal(result.value.text.startsWith('正文'), true, 'the text was not trimmed')
  }
})

test('an article longer than the cap is cut rather than rendered whole', () => {
  const result = readable({ text: 'x'.repeat(MAX_READER_CHARS + 5000) })
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.value.text.length, MAX_READER_CHARS)
})

test('escaping is what keeps a page from writing this app’s own markup', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;')
  assert.equal(escapeHtml(`"'&`), '&quot;&#39;&amp;')
})

test('headings come out as headings, and paragraph breaks stay breaks', () => {
  const html = renderReaderPage(
    { title: 'T', byline: '', text: '## 小标题\n\n第一段\n第二行\n\n第二段', url: '' },
    ''
  )
  assert.match(html, /<h3>小标题<\/h3>/, 'a second-level markdown heading did not become an h3')
  assert.match(html, /<p>第一段<br>第二行<\/p>/, 'a single newline was not kept as a line break')
  assert.match(html, /<p>第二段<\/p>/)
})

test('the reader page carries the source link only when it has one', () => {
  const withUrl = renderReaderPage({ title: 't', byline: '', text: 'a\n\nb', url: 'https://example.test/a' }, '')
  assert.match(withUrl, /href="https:\/\/example\.test\/a"/)
  const without = renderReaderPage({ title: 't', byline: '', text: 'a\n\nb', url: '' }, '')
  assert.equal(without.includes('原文：'), false)
})

test('an empty title is said out loud instead of rendering a blank line', () => {
  assert.match(renderReaderPage({ title: '', byline: '', text: 'a\n\nb', url: '' }, ''), /（没有标题）/)
  assert.match(renderReaderNotice('这页没抽出正文。', ''), /这页没抽出正文。/)
})

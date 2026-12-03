import assert from 'node:assert/strict'
import test from 'node:test'

import { historySummary } from '../src/main/history-summary.js'
import { pageCopy } from '../src/shared/page-copy.js'

/**
 * @kind regression
 *
 * The history header used to escape its notice before inserting it into a sentence that was escaped
 * again, so a title or a migration problem containing `&`, `<` or `"` showed the entity text instead
 * of the character. Escaping happens once, on the finished sentence.
 */

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)

test('a notice with html characters is escaped exactly once', () => {
  const copy = pageCopy('zh-CN').history
  const html = historySummary(copy, '读不出 "A&B" <记录>', 12, 5, escape)
  assert.match(html, /&quot;A&amp;B&quot;/)
  assert.match(html, /&lt;记录&gt;/)
  assert.doesNotMatch(html, /&amp;lt;|&amp;quot;|&amp;amp;/)
  assert.match(html, /12 条记录/)
})

test('the English summary uses the same one-pass rule', () => {
  const copy = pageCopy('en').history
  const html = historySummary(copy, 'problem <x> & "y"', 3, 1, escape)
  assert.match(html, /problem &lt;x&gt; &amp; &quot;y&quot;/)
  assert.doesNotMatch(html, /&amp;lt;/)
})

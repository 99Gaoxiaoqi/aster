import assert from 'node:assert/strict'
import test from 'node:test'

import { renderRecallPage } from '../src/main/recall-page.js'

/**
 * @kind contract
 *
 * The recall page is a generated document reading user-controlled titles and addresses. It must escape
 * them, speak the interface language, and say plainly when the model did not widen the search - a page
 * that silently claims a model answer would make the fallback invisible.
 */

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)

const visit = (url: string, title: string) => ({
  url,
  title,
  visitedAt: 1,
  visitCount: 1,
  firstVisitedAt: 1,
  owner: 'user' as const
})

test('results are links with escaped user text', () => {
  const html = renderRecallPage({
    query: 'rust',
    visits: [visit('https://example.test/a', '<b>Rust</b> async')],
    widened: false,
    escape,
    style: '',
    lang: 'en'
  })
  assert.match(html, /<html lang="en">/)
  assert.match(html, /Find in what you’ve seen/)
  assert.match(html, /href="https:\/\/example.test\/a"/)
  assert.match(html, /&lt;b&gt;Rust&lt;\/b&gt; async/)
  assert.doesNotMatch(html, /<b>Rust<\/b>/)
})

test('an empty result says so in the requested language', () => {
  const english = renderRecallPage({ query: 'nothing', visits: [], widened: false, escape, style: '', lang: 'en' })
  assert.match(english, /Nothing you have visited matches/)
  assert.doesNotMatch(english, /[\u4e00-\u9fff]/)

  const chinese = renderRecallPage({ query: '没有', visits: [], widened: true, escape, style: '', lang: 'zh-CN' })
  assert.match(chinese, /没有找到你看过的相关页面/)
  assert.match(chinese, /已把查询换成更可能/)
})

test('the fallback note is shown when the model was not used', () => {
  const html = renderRecallPage({ query: 'x', visits: [], widened: false, escape, style: '', lang: 'en' })
  assert.match(html, /did not answer in time/)
})

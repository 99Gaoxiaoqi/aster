import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  fill,
  pageCopy,
  resolvePageLanguage,
  type PageCopy
} from '../src/shared/page-copy.js'
import { renderErrorPage } from '../src/main/error-page.js'
import { renderBookmarksPage } from '../src/main/bookmarks-page.js'
import { renderDownloadsPage } from '../src/main/downloads-page.js'
import { renderActivityPage } from '../src/main/activity-page.js'

/**
 * @kind contract
 *
 * Generated pages must speak the app's language, and both language objects must have the same shape.
 * A page the browser writes about its own failure is the worst place to leave an English sentence in a
 * Chinese window, so it is checked from the rendered html rather than from the copy table alone.
 */
const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)

const CJK = /[\u4e00-\u9fff]/

const shape = (value: unknown, prefix = ''): string[] => {
  if (value === null || typeof value !== 'object') return [prefix]
  return Object.entries(value).flatMap(([key, child]) => shape(child, `${prefix}.${key}`))
}

test('both page languages define the same keys', () => {
  const zh = shape(pageCopy('zh-CN')).sort()
  const en = shape(pageCopy('en')).sort()
  assert.deepEqual(en, zh)
})

test('the system language decides, and an explicit setting wins', () => {
  assert.equal(resolvePageLanguage('system', 'zh-CN'), 'zh-CN')
  assert.equal(resolvePageLanguage('system', 'en-GB'), 'en')
  assert.equal(resolvePageLanguage('en', 'zh-CN'), 'en')
  assert.equal(resolvePageLanguage('zh-CN', 'en-US'), 'zh-CN')
  assert.equal(resolvePageLanguage('', 'fr-FR'), 'en')
})

test('the error page speaks English with its code folded into details', () => {
  const html = renderErrorPage({
    url: 'https://missing.test/',
    code: -105,
    description: 'NAME_NOT_RESOLVED',
    escape,
    style: '',
    lang: 'en'
  })
  assert.match(html, /<html lang="en">/)
  assert.match(html, /<details class="code">/)
  assert.ok(!CJK.test(html), 'an English error page contains Chinese copy')
  assert.match(html, /NAME_NOT_RESOLVED/)
  assert.match(html, /missing\.test/)
})

test('the list pages speak the requested language and keep user text escaped', () => {
  const bookmarks = renderBookmarksPage({
    bookmarks: [{ url: 'https://x.test/', title: '<b>x</b>', addedAt: 0 }],
    notice: '',
    escape,
    style: '',
    lang: 'en'
  })
  assert.match(bookmarks, /Bookmarks/)
  assert.ok(!CJK.test(bookmarks))
  assert.match(bookmarks, /&lt;b&gt;x&lt;\/b&gt;/)
  assert.doesNotMatch(bookmarks, /<b>x<\/b>/)

  const downloads = renderDownloadsPage({ downloads: [], notice: '', escape, style: '', lang: 'en' })
  assert.match(downloads, /No downloads yet/)
  assert.ok(!CJK.test(downloads))

  const activity = renderActivityPage({ entries: [], notice: '', escape, style: '', lang: 'en' })
  assert.match(activity, /No activity yet/)
  assert.ok(!CJK.test(activity))
})

test('an unknown internal address follows the interface language', () => {
  const english = pageCopy('en').unknown
  assert.ok(!CJK.test(english.title + english.heading + english.newTab + english.history))
  const source = readFileSync(path.join(process.env.ASTER_REPO_ROOT ?? '', 'src/main/index.ts'), 'utf8')
  const start = source.indexOf('function unknownInternalPage')
  assert.ok(start >= 0)
  const body = source.slice(start, source.indexOf('\n}', start))
  assert.match(body, /pageLanguage\(\)/)
  assert.match(body, /lang="\$\{htmlLang\}"/)
  assert.match(body, /copy\.heading/)
  // A `doesNotMatch(body, /lang="zh-CN"/)` sat here and was removed: the positive assertion one line up already
  // pins the language to `htmlLang`, so the negative could only fail where the positive had failed first — and
  // if the window were cut short, the negative would pass *because* it could no longer see anything.
})

test('a flagged bookmark title is annotated, never rewritten', () => {
  const html = renderBookmarksPage({
    bookmarks: [{ url: 'https://x.test/', title: '鏂板缓', addedAt: 0, suspectEncoding: true }],
    notice: '',
    escape,
    style: '',
    lang: 'en'
  })
  assert.match(html, /鏂板缓/)
  assert.match(html, /possible encoding damage/)
})

test('a filled sentence keeps its placeholders when a value is missing', () => {
  const copy: PageCopy = pageCopy('en')
  assert.equal(fill(copy.activity.hidden, { count: 3 }), '3 more entries are not shown')
  assert.equal(fill('x {missing} y', {}), 'x {missing} y')
})

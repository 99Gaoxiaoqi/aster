/**
 * @kind detection
 *
 * A markdown table in an agent reply stays inside the panel.
 *
 * The break this closes (real window, 2026-12-05): a reply contained a GFM table whose cell held a pasted
 * `accounts.google.com/...&idnf=...` url. The browser's default table layout gave that column the width of
 * the url, the table pushed the agent panel into a horizontal scrollbar, and every other cell was clipped.
 *
 * Three parts are asserted because each one alone leaves the break open:
 *
 *   1. the stylesheet gives the table a fixed layout and breaks long tokens (a wide table with wrapping
 *      cells still overflows on the one unbroken token),
 *   2. the url cell is the exception - one line, ellipsized (a breaking url cell loses the host/path order
 *      that makes an address readable),
 *   3. the cell renderer sets `title` from the cell's full text (an ellipsis with no title makes the hidden
 *      part unreachable).
 *
 * What this cannot see: the computed widths in a real panel. That is layer-3 evidence and needs a window;
 * this file pins the rules the layout is built from.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { isUrlText, textOf } from '../src/renderer/src/markdown-table.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const rule = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const found = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  assert.ok(found !== null, `styles.css has no rule for ${selector}`)
  return found[1] ?? ''
}

test('a cell that is only an address is recognised, and prose that mentions one is not', () => {
  assert.equal(isUrlText('https://www.example.com/page?q=1'), true, 'a full url')
  assert.equal(
    isUrlText('accounts.google.com/o/oauth2/v2/auth?client_id=1&idnf=gaoxiaogi99%40gmail.com'),
    true,
    'the scheme-less host+path+query form that broke the real panel'
  )
  assert.equal(isUrlText('www.baidu.com'), true, 'a bare host')
  assert.equal(isUrlText('  example.com/search  '), true, 'markdown pads cells with whitespace')
  assert.equal(isUrlText('see accounts.google.com for details'), false, 'a sentence with spaces wraps as prose')
  assert.equal(isUrlText(''), false)
  assert.equal(isUrlText('1.5'), false, 'a decimal number is not a host')
})

test('the title text flattens nested children', () => {
  assert.equal(textOf('plain'), 'plain')
  assert.equal(textOf(['a', 2, ['b']]), 'a2b')
  assert.equal(textOf({ props: { children: ['x', { props: { children: 'y' } }] } }), 'xy')
  assert.equal(textOf(null), '')
})

test('the table is fixed-layout and its cells break long tokens', () => {
  const css = read('src/renderer/src/styles.css')
  const table = rule(css, '.message-body table')
  assert.match(table, /table-layout:\s*fixed/, 'without a fixed layout the widest cell sizes the table')
  assert.match(table, /max-width:\s*100%/)
  const cells = rule(css, '.message-body th, .message-body td')
  assert.match(cells, /overflow-wrap:\s*anywhere/, 'an unbroken token must be allowed to break')
  assert.match(cells, /word-break:\s*break-word/)
})

test('the url cell stays on one line and ellipsizes', () => {
  const css = read('src/renderer/src/styles.css')
  const urlCell = rule(css, '.message-body td.url-cell')
  assert.match(urlCell, /white-space:\s*nowrap/)
  assert.match(urlCell, /overflow:\s*hidden/)
  assert.match(urlCell, /text-overflow:\s*ellipsis/)
})

test('the reply renderer hands every cell its full text as a title', () => {
  // Two files, two claims: the stream must hand react-markdown the cell renderers (as module-level
  // constants now, so a re-render reuses the same object instead of breaking memoisation), and the
  // renderers themselves must add title/url-cell. Read separately so an unrelated line in either file
  // cannot satisfy the other's assertion.
  const stream = read('src/renderer/src/agent-message-stream.tsx')
  assert.match(
    stream,
    /const MARKDOWN_COMPONENTS = \{ td: MarkdownTableCell, th: MarkdownTableHeader \}/,
    'the markdown table cells must go through the renderer that adds title/url-cell'
  )
  assert.match(
    stream,
    /components=\{MARKDOWN_COMPONENTS\}/,
    'react-markdown must receive the module-level mapping, not a fresh object on every render'
  )
  assert.match(
    stream,
    /remarkPlugins=\{REMARK_PLUGINS\}/,
    'the remark plugins must be a module-level constant as well'
  )
  const parts = read('src/renderer/src/agent-panel-parts.tsx')
  assert.match(parts, /title: text/, 'the cell title is the full cell text')
  assert.match(parts, /isUrlText\(text\) \? \{ className: 'url-cell' \}/, 'the url class comes from the same text')
  assert.match(parts, /node: _node/, "react-markdown's node must not be spread onto the DOM element")
})

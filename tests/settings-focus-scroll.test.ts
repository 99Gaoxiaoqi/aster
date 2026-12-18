/**
 * @kind behavior
 *
 * Three small things the settings surface promised and did not do: keyboard focus could walk out of
 * the modal into the page behind it (and closing it dropped focus on <body>), a pane switch kept the
 * previous pane's scroll offset, and the document's `lang` stayed `en` while the whole interface was
 * Chinese.
 *
 * The wrap-around and the language mapping are pure functions and are driven directly here. The
 * settings component itself is React and is not imported by the suite: the wiring (which handler calls
 * the helper, which close paths hand focus back, where the panes box scroll position is cleared) is read
 * from its source with comments stripped, and the real-window reading (40 Tabs, Esc, scrollTop, reload)
 * is the tester's, with a command and a unit.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { codeOnly } from './support/source-window.js'
import { nextFocusable } from '../src/renderer/src/focus-modality'
import {
  LANG_ATTR,
  applyDocumentLanguage,
  clearAppearance,
  documentLanguage,
} from '../src/renderer/src/apply-appearance'
import { resolveLanguage } from '../src/renderer/src/i18n'
import { setLanguageSetting } from '../src/renderer/src/use-i18n'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const settings = codeOnly(readFileSync(join(root, 'src/renderer/src/settings.tsx'), 'utf8'))

/** One indented function body, from its signature to the closing brace at the same indent. */
const block = (signature: string): string => {
  const at = settings.indexOf(signature)
  assert.ok(at >= 0, `missing signature: ${signature}`)
  const end = settings.indexOf('\n  }\n', at)
  assert.ok(end > at, `${signature} does not close on its own line`)
  const body = settings.slice(at, end + 4)
  assert.ok(body.length >= 100, `${signature} came out ${body.length} chars: the window is too small to judge`)
  return body
}

const fakeRoot = () => {
  const attributes = new Map<string, string>()
  const properties = new Map<string, string>()
  return {
    attributes,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
    style: {
      setProperty: (name: string, value: string) => void properties.set(name, value),
      removeProperty: (name: string) => void properties.delete(name),
    },
  }
}

test('Tab wraps inside the dialog from the last control to the first, and Shift+Tab the other way', () => {
  const items = ['search', 'nav-general', 'nav-browse', 'done'] as const
  assert.equal(nextFocusable(items, 'done', false), 'search', 'Tab on the last control leaves the dialog')
  assert.equal(nextFocusable(items, 'search', true), 'done', 'Shift+Tab on the first control leaves the dialog')
  assert.equal(nextFocusable(items, 'nav-general', false), 'nav-browse')
  assert.equal(nextFocusable(items, 'nav-browse', true), 'nav-general')
  // A pane swap can drop focus to <body>; the next Tab has to re-enter the dialog from the near end.
  assert.equal(nextFocusable(items, null, false), 'search')
  assert.equal(nextFocusable(items, null, true), 'done')
  assert.equal(nextFocusable(items, { tag: 'body' }, false), 'search')
  assert.equal(nextFocusable([], 'x', false), null, 'an empty dialog must not hand focus to a missing item')
})

test('the settings dialog traps Tab and hands focus back to the control that opened it', () => {
  const choosePane = block('const choosePane = (id: string): void => {')
  assert.match(
    choosePane,
    /panesRef\.current\.scrollTop = 0/,
    'choosePane no longer resets the panes box scroll position, so a new pane opens at the old offset'
  )
  assert.match(settings, /className="settings-panes"\s+ref=\{panesRef\}/, 'the panes box is not bound to the scroll ref')

  const close = block('const close = (): void => {')
  assert.match(close, /openerRef\.current\?\.focus\(\)/, 'closing the dialog no longer hands focus back to the opener')
  assert.match(
    settings,
    /if \(open !== wasOpenRef\.current\) \{[\s\S]{0,260}document\.activeElement/,
    'the opener is not captured when the dialog opens, so there is nothing to hand focus back to'
  )
  assert.match(
    settings,
    /const active = document\.activeElement[\s\S]{0,200}active !== document\.body/,
    'a body capture would hand focus back to <body> - the state this change exists to remove'
  )

  assert.match(settings, /if \(event\.key !== 'Tab'\) return/, 'the trap does not filter for Tab')
  assert.match(
    settings,
    /nextFocusable\(focusableIn\(dialog\), document\.activeElement, event\.shiftKey\)\?\.focus\(\)/,
    'the Tab handler no longer moves focus through the dialog list'
  )
  assert.match(
    settings,
    /document\.addEventListener\('keydown', onKeyDown, true\)/,
    'the trap is not on the document in capture phase, so an inner control that stops propagation can let Tab escape'
  )
  assert.match(settings, /if \(!open\) return\n\s+const onKeyDown/, 'the trap is not scoped to the open dialog')

  // The scrim's press is the one close path with a browser default between the handler and the next
  // frame: pressing a non-focusable overlay moves focus to <body> unless the press is prevented, which
  // undoes the focus close() just handed back. A synthetic mousedown never runs that default, so this
  // is pinned at the source (the real-window reading is the tester's).
  assert.match(
    settings,
    /onMouseDown=\{\(event\) => \{[\s\S]{0,420}event\.preventDefault\(\)\s+close\(\)/,
    'the scrim press no longer prevents the default focus change before closing, so focus lands on <body>'
  )
  assert.match(
    settings,
    /onMouseDown=\{\(event\) => \{[\s\S]{0,120}event\.target !== event\.currentTarget/,
    'the scrim handler no longer checks the press is on the overlay itself'
  )
})

test('the document language follows the interface language', () => {
  assert.equal(documentLanguage('zh-CN'), 'zh-CN')
  assert.equal(documentLanguage('en'), 'en')

  const root = fakeRoot()
  applyDocumentLanguage('zh-CN', root)
  assert.equal(root.attributes.get(LANG_ATTR), 'zh-CN')
  assert.equal(root.attributes.get('lang'), 'zh-CN')
  applyDocumentLanguage('en', root)
  assert.equal(root.attributes.get('lang'), 'en')

  clearAppearance(root)
  assert.equal(root.attributes.get('lang'), undefined, 'clearing the appearance left a stale lang attribute')
})

test('applying the language writes <html lang> on startup and on change, including after a reload', () => {
  const attributes = new Map<string, string>()
  const holder = globalThis as { document?: unknown }
  const previous = holder.document
  holder.document = {
    documentElement: { setAttribute: (name: string, value: string) => void attributes.set(name, value) },
  }
  try {
    // First call is `system` while the module already starts on `system`: the listener early-return
    // must not skip the attribute write, or a reload on a Chinese system stays lang="en".
    setLanguageSetting('system')
    assert.equal(attributes.get('lang'), resolveLanguage('system', navigator.language))

    setLanguageSetting('zh-CN')
    assert.equal(attributes.get('lang'), 'zh-CN')
    setLanguageSetting('en')
    assert.equal(attributes.get('lang'), 'en')
    setLanguageSetting('zh-CN')
    assert.equal(attributes.get('lang'), 'zh-CN')
  } finally {
    if (previous === undefined) delete holder.document
    else holder.document = previous
  }
})

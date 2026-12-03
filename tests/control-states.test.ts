import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { ACTIONS } from '../src/shared/actions.js'
import { EMPTY_MENU_CONTEXT, type MenuContext, menuItemsFor } from '../src/shared/context-menu.js'
import { ACTION_ICON_IDS } from '../src/renderer/src/action-icon-ids.js'
import { DISABLED_HINT_MS } from '../src/renderer/src/disabled-reason-model.js'
import { zhCN } from '../src/renderer/src/messages.js'

/**
 * @kind contract
 *
 * One scale for control states, one icon table, one reason for every grey control.
 *
 * These are the three ways the round could silently regress: a new control re-invents `opacity: .5`,
 * an icon is added for an id the toolbar cannot render, and a disabled row loses the sentence that
 * explains it. Each is checked against source because none of them needs a window to be wrong.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

test('control states are tokens, and disabled is one opacity', () => {
  const css = read('src/renderer/src/styles.css')
  for (const token of ['--control-rest:', '--control-hover:', '--control-press:', '--control-disabled:']) {
    assert.ok(css.includes(token), `missing state token ${token}`)
  }
  assert.match(css, /button:not\(:disabled\):active\s*\{\s*transform:\s*scale\(\.97\)/)
  assert.match(css, /button:disabled\s*\{[^}]*opacity:\s*var\(--control-disabled\)/)
  for (const override of ['.nav-button:disabled', '.group-editor-save:disabled', '.pin-add:disabled']) {
    assert.ok(!css.includes(override), `${override} still overrides the shared disabled state`)
  }
})

test('every toolbar icon names an action the toolbar can render', () => {
  const ids = new Set(ACTIONS.map((action) => action.id))
  for (const id of ACTION_ICON_IDS) {
    assert.ok(ids.has(id), `icon mapped to unknown action ${id}`)
  }
  for (const id of ['tabs:pin', 'bookmarks:add', 'find:open', 'page:devTools']) {
    assert.ok(ACTION_ICON_IDS.includes(id as never), `priority action ${id} has no icon`)
  }
})

test('the disabled reason waits two seconds and is mounted at the root', () => {
  assert.equal(DISABLED_HINT_MS, 2000)
  assert.match(read('src/renderer/src/App.tsx'), /<DisabledReasonLayer \/>/)
  const css = read('src/renderer/src/styles.css')
  assert.match(css, /\.reason-tip\s*\{[^}]*position:\s*fixed/)
})

test('every disabled menu row carries a reason', () => {
  const contexts: MenuContext[] = [
    EMPTY_MENU_CONTEXT,
    { ...EMPTY_MENU_CONTEXT, hasTab: true },
    { ...EMPTY_MENU_CONTEXT, hasTab: true, ownership: 'agent' },
    { ...EMPTY_MENU_CONTEXT, hasTab: true, pinned: true },
    { ...EMPTY_MENU_CONTEXT, hasTab: true, canGoBack: true, canGoForward: true }
  ]
  const missing: string[] = []
  for (const kind of ['tab', 'page'] as const) {
    for (const context of contexts) {
      for (const item of menuItemsFor(kind, context)) {
        if (item.kind !== 'action' || item.enabled) continue
        if (item.reason === null) missing.push(`${kind}: ${item.id}`)
        else assert.ok(item.reason in zhCN, `reason ${item.reason} has no copy`)
      }
    }
  }
  assert.deepEqual(missing, [], `disabled rows with no reason: ${missing.join(', ')}`)
})

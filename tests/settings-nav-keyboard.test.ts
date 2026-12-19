/**
 * @kind regression
 *
 * Settings section keyboard switching (#258): roving tabindex on the wide nav list, arrow/Home/End
 * movement with wrap on the way down and the first item's ArrowUp returning to the search field,
 * the dialog-local Ctrl+1..9 jump (yielding to the shortcut table, exempting text fields and nested
 * dialogs), and the visible hint line.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { ACTIONS } from '../src/shared/actions.js'
import { settingsNavCopy } from '../src/renderer/src/copy/settings-nav.js'
import {
  controlDigitOfAccelerator,
  isEditableTarget,
  isNestedSurface,
  navDigitFromEvent,
  navEdge,
  navMove,
  navStep,
  reservedNavDigits,
  searchMove
} from '../src/renderer/src/settings-nav-keyboard.js'
import { codeOnly } from './support/source-window.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const cleanCss = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

const ruleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp('(?:^|\\}|\\,)\\s*' + escaped + '\\s*(?:,[^{}]*)?\\{([^{}]*)\\}')
  const match = pattern.exec(cleanCss(css))
  assert.ok(match, `missing CSS rule: ${selector}`)
  return match[1].replace(/\s+/g, ' ').trim()
}

const hasHeightDeclaration = (body: string): boolean => /(?:^|[;\s])height\s*:/.test(body)

const SETTINGS = codeOnly(read('src/renderer/src/settings.tsx'))
const STYLES = read('src/renderer/src/styles.css')

test('K1: nav movement wraps downward, stays inside in the middle, and ArrowUp on the first item leaves for search', () => {
  assert.equal(navStep(0, 1, 9), 1)
  assert.equal(navStep(8, 1, 9), 0, 'ArrowDown on the last item must wrap to the first')
  assert.equal(navStep(0, -1, 9), 8)
  assert.equal(navEdge('first', 9), 0)
  assert.equal(navEdge('last', 9), 8)
  assert.equal(navStep(0, 1, 0), -1)
  assert.equal(navEdge('first', 0), -1)

  const opts = { firstUpToSearch: true }
  assert.deepEqual(navMove('ArrowDown', 0, 9, opts), { kind: 'focus', index: 1 })
  assert.deepEqual(navMove('ArrowDown', 8, 9, opts), { kind: 'focus', index: 0 })
  assert.deepEqual(navMove('ArrowUp', 4, 9, opts), { kind: 'focus', index: 3 })
  assert.deepEqual(navMove('ArrowUp', 0, 9, opts), { kind: 'search' }, 'first item ArrowUp returns to the search field (PM ruling A)')
  assert.deepEqual(navMove('ArrowUp', 0, 9, { firstUpToSearch: false }), { kind: 'focus', index: 8 })
  assert.deepEqual(navMove('Home', 4, 9, opts), { kind: 'focus', index: 0 })
  assert.deepEqual(navMove('End', 4, 9, opts), { kind: 'focus', index: 8 })
  assert.deepEqual(navMove('Enter', 4, 9, opts), { kind: 'none' })
  assert.deepEqual(navMove('ArrowDown', 0, 0, opts), { kind: 'none' })
})

test('K3: search ArrowDown/ArrowUp focus the first/last result, and an empty list stays put', () => {
  assert.deepEqual(searchMove('ArrowDown', 3), { kind: 'focus', index: 0 })
  assert.deepEqual(searchMove('ArrowUp', 3), { kind: 'focus', index: 2 })
  assert.deepEqual(searchMove('ArrowDown', 0), { kind: 'none' })
  assert.deepEqual(searchMove('Enter', 3), { kind: 'none' })
  assert.deepEqual(searchMove('ArrowLeft', 3), { kind: 'none' })
})

test('K2: Ctrl+1..9 is read only from exact Ctrl plus one digit', () => {
  const base = { key: '1', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }
  assert.equal(navDigitFromEvent(base), 1)
  assert.equal(navDigitFromEvent({ ...base, key: '9' }), 9)
  assert.equal(navDigitFromEvent({ ...base, key: '0' }), null)
  assert.equal(navDigitFromEvent({ ...base, key: 'a' }), null)
  assert.equal(navDigitFromEvent({ ...base, shiftKey: true }), null)
  assert.equal(navDigitFromEvent({ ...base, altKey: true }), null)
  assert.equal(navDigitFromEvent({ ...base, metaKey: true }), null)
  assert.equal(navDigitFromEvent({ ...base, ctrlKey: false }), null)
})

test('K2: text fields, contenteditable and nested dialogs are exempt; a plain button is not', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true)
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true)
  assert.equal(isEditableTarget({ tagName: 'select' }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true)
  const contentEditableTarget = {
    tagName: 'SPAN',
    closest(this: unknown, selector: string) {
      assert.equal(this, contentEditableTarget, 'closest must be invoked on the target element')
      return selector.includes('contenteditable') ? {} : null
    }
  }
  assert.equal(isEditableTarget(contentEditableTarget), true)
  const plainButton = {
    tagName: 'BUTTON',
    isContentEditable: false,
    closest(this: unknown) {
      assert.equal(this, plainButton, 'closest must be invoked on the target element')
      return null
    }
  }
  assert.equal(isEditableTarget(plainButton), false)
  assert.equal(isEditableTarget(null), false)

  const settingsDialog = { id: 'settings' }
  const nestedDialog = { id: 'nested' }
  const nestedTarget = {
    closest(this: unknown, _selector: string) {
      assert.equal(this, nestedTarget, 'closest must be invoked on the target element')
      return nestedDialog
    }
  }
  const settingsTarget = {
    closest(this: unknown, _selector: string) {
      assert.equal(this, settingsTarget, 'closest must be invoked on the target element')
      return settingsDialog
    }
  }
  const plainTarget = {
    closest(this: unknown, _selector: string) {
      assert.equal(this, plainTarget, 'closest must be invoked on the target element')
      return null
    }
  }
  assert.equal(isNestedSurface(nestedTarget, settingsDialog), true)
  assert.equal(isNestedSurface(settingsTarget, settingsDialog), false)
  assert.equal(isNestedSurface(plainTarget, settingsDialog), false)
  assert.equal(isNestedSurface(null, settingsDialog), false)
})

test('K2: reserved digits follow the effective shortcut table (override first) per platform', () => {
  assert.equal(controlDigitOfAccelerator('Ctrl+1', 'other'), 1)
  assert.equal(controlDigitOfAccelerator('Control+9', 'mac'), 9)
  assert.equal(controlDigitOfAccelerator('CmdOrCtrl+2', 'other'), 2)
  assert.equal(controlDigitOfAccelerator('CmdOrCtrl+2', 'mac'), null, 'CmdOrCtrl is Command on macOS, not Control')
  assert.equal(controlDigitOfAccelerator('Ctrl+Shift+1', 'other'), null)
  assert.equal(controlDigitOfAccelerator('Ctrl+Alt+1', 'other'), null)
  assert.equal(controlDigitOfAccelerator('Ctrl+0', 'other'), null)
  assert.equal(controlDigitOfAccelerator('Ctrl+T', 'other'), null)
  assert.equal(controlDigitOfAccelerator(null, 'other'), null)

  const rows = [
    { accelerator: 'CmdOrCtrl+T', override: null },
    { accelerator: 'CmdOrCtrl+W', override: 'Ctrl+3' },
    { accelerator: 'Ctrl+4', override: null },
    { accelerator: 'Ctrl+5', override: 'Ctrl+6' }
  ]
  assert.deepEqual([...reservedNavDigits(rows, 'other')].sort(), [3, 4, 6], 'an override replaces the default digit')
  assert.deepEqual([...reservedNavDigits([{ accelerator: 'CmdOrCtrl+2', override: null }], 'mac')], [])
})

test('K1/K3/K4 wiring: roving tabindex, aria-keyshortcuts, search and list handlers, one hint line', () => {
  assert.match(SETTINGS, /tabIndex=\{id === current \? 0 : -1\}/, 'nav items do not use a roving tabindex')
  assert.match(SETTINGS, /aria-keyshortcuts=\{`Control\+\$\{index \+ 1\}`\}/, 'nav items do not expose their Ctrl+N shortcut')
  assert.match(SETTINGS, /<div className="settings-nav-list" ref=\{navListRef\}>/)
  assert.match(SETTINGS, /onKeyDown=\{\(event\) => onNavKeyDown\(event, index, id\)\}/)
  assert.match(SETTINGS, /onKeyDown=\{onSearchKeyDown\}/)
  assert.match(SETTINGS, /ref=\{searchRef\}/)
  assert.match(SETTINGS, /navMove\(event\.key, index, results\.length, \{ firstUpToSearch: true \}\)/)
  assert.match(SETTINGS, /if \(move\.kind === 'search'\) \{\s*searchRef\.current\?\.focus\(\)\s*return\s*\}/)
  assert.match(SETTINGS, /const move = searchMove\(event\.key, results\.length\)/)
  assert.match(SETTINGS, /<p className="settings-nav-hint">\{navCopy\.hint\}<\/p>/)
  assert.match(SETTINGS, /element\.tabIndex >= 0/, 'the dialog focus trap must skip roving tabindex=-1 nav items')
})

test('K2 wiring: the dialog-local Ctrl+1..9 handler lives in the settings dialog and announces through settings-live', () => {
  const dialogAt = SETTINGS.indexOf('className={`dialog settings-dialog')
  assert.ok(dialogAt >= 0, 'missing the settings dialog element')
  const dialog = SETTINGS.slice(dialogAt)
  assert.match(dialog, /const digit = navDigitFromEvent\(event\)/)
  assert.match(dialog, /if \(isEditableTarget\(event\.target\) \|\| isEditableTarget\(document\.activeElement\)\) return/)
  assert.match(dialog, /if \(isNestedSurface\(event\.target, dialogRef\.current\)\) return/)
  assert.match(dialog, /if \(reservedDigits\.has\(digit\)\) return/)
  assert.match(dialog, /const target = results\[digit - 1\]\?\.section/)
  assert.match(dialog, /const focusInNav = navListRef\.current\?\.contains\(document\.activeElement\) \?\? false/)
  assert.match(dialog, /choosePane\(target\.id\)\s+announce\(target\.label\)\s+if \(focusInNav\) focusNav\(target\.id\)/)

  assert.equal((SETTINGS.match(/className="settings-live"/g) ?? []).length, 1, 'there must stay exactly one settings live region')
  assert.equal((SETTINGS.match(/aria-live=/g) ?? []).length, 1, 'the dialog must not add a second live region')
  assert.match(SETTINGS, /window\.aster\.keybindings\s*\.get\(\)/)
  assert.ok(!SETTINGS.includes('keybindings.save'), 'the local Ctrl+1..9 shortcut must not be registered in the global table')
})

test('K2: the global action table stays free of Ctrl+1..9 defaults', () => {
  for (const action of ACTIONS) {
    if (action.accelerator === null) continue
    assert.equal(
      controlDigitOfAccelerator(action.accelerator, 'other'),
      null,
      `${action.id} claims a Ctrl+digit in the global table, so the local jump would be shadowed`
    )
  }
})

test('K4: the hint copy exists in both languages and the stylesheet renders it faint, small, and hidden narrow', () => {
  const zh = settingsNavCopy('zh-CN').hint
  const en = settingsNavCopy('en').hint
  assert.equal(zh, '↑↓ 切换分区 · Ctrl+1–9 直达')
  assert.ok(en.length > 0 && en !== zh, 'the English hint must be translated')
  assert.match(zh, /Ctrl\+1–9/)
  assert.match(en, /Ctrl\+1–9/)

  const hint = ruleBody(STYLES, '.settings-nav .settings-nav-hint')
  assert.match(hint, /color:\s*var\(--ink-faint\)/, 'the hint must use the faint ink token, not a literal colour')
  assert.match(hint, /font-size:\s*calc\(12px \* var\(--font-scale\)\)/)
  assert.ok(!hasHeightDeclaration(hint), 'the hint must not add a height rule to the row-unit table')
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(hint), 'the hint must not carry a literal colour')

  const narrow = /@media \(max-width: 860px\)\s*\{([\s\S]*?)\n\}/.exec(cleanCss(STYLES))
  assert.ok(narrow, 'missing the narrow settings media query')
  assert.match(narrow[1], /\.settings-nav \.settings-nav-hint\s*\{\s*display:\s*none;\s*\}/)
})

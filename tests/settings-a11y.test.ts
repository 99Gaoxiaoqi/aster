import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { keyCaptureAriaLabel } from '../src/renderer/src/copy/settings-a11y.js'

/**
 * @kind regression
 *
 * Settings state and accessibility (#252): a disabled primary action stays readable, a mouse-focused
 * field shows a solid accent edge while the keyboard ring stays as it was, shortcut buttons carry an
 * accessible name and an armed state, and the wide right column names the pane it is showing.
 */

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const rule = (css: string, selector: string): string => {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const pattern = new RegExp('(?:^|\\})\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^{}]*)\\}')
  const match = pattern.exec(clean)
  assert.ok(match, `missing CSS rule: ${selector}`)
  return match[1].replace(/\s+/g, ' ').trim()
}

const blockTokens = (css: string, selector: string): string => {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const pattern = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^{}]*)\\}')
  const match = pattern.exec(clean)
  assert.ok(match, `missing CSS block: ${selector}`)
  return match[1]
}

const tokenValue = (block: string, name: string): string => {
  const match = new RegExp(name.replace(/-/g, '\\-') + '\\s*:\\s*(#[0-9a-fA-F]{6})').exec(block)
  assert.ok(match, `missing token ${name}`)
  return match[1]
}

const luminance = (hex: string): number => {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
  const linear = channels.map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

test('B8: a disabled primary action keeps full opacity and a readable quiet-surface label', () => {
  const css = read('src/renderer/src/styles.css')
  const disabled = rule(css, '.primary:disabled')
  assert.match(disabled, /background:\s*var\(--surface-secondary\)/)
  assert.match(disabled, /color:\s*var\(--ink-faint\)/)
  assert.match(disabled, /border:\s*1px solid var\(--separator\)/)
  assert.match(disabled, /opacity:\s*1/, 'a disabled primary must not drop the whole button to 40% opacity')

  const light = blockTokens(css, ':root')
  const dark = blockTokens(css, "[data-theme='dark']")
  for (const [label, block] of [['light', light], ['dark', dark]] as const) {
    const ratio = contrast(tokenValue(block, '--ink-faint'), tokenValue(block, '--surface-secondary'))
    assert.ok(ratio >= 4.5, `${label} disabled primary label contrast ${ratio.toFixed(2)}:1 is under AA`)
  }
})

test('B9: mouse focus on settings fields uses the solid accent edge; keyboard focus-visible ring stays', () => {
  const css = read('src/renderer/src/styles.css')
  const selectors = [
    '.field input:focus,\n.field select:focus',
    '.field-control:focus',
    '.field-textarea:focus',
    '.engine-settings-model:focus',
    '.settings-nav .settings-search:focus',
    '.settings-pane .field > textarea:focus',
    '.rename-form input:focus'
  ]
  for (const selector of selectors) {
    const body = rule(css, selector)
    assert.match(body, /border-color:\s*var\(--accent\)(?:;|$)/, `${selector} does not use the solid accent edge`)
    assert.ok(!body.includes('var(--accent-line)'), `${selector} still uses the translucent accent-line`)
  }
  assert.match(
    css,
    /\[data-input="keyboard"\] input:focus-visible,\n\[data-input="keyboard"\] textarea:focus-visible \{\n  outline: 2px solid var\(--accent\);\n  outline-offset: 2px;/,
    'the keyboard focus-visible 2px ring was changed'
  )
})

test('B10: shortcut buttons name their action and current key, and armed is a visible state', () => {
  assert.equal(keyCaptureAriaLabel('zh-CN', '新窗口', 'Ctrl+N'), '新窗口：Ctrl+N，点击重新绑定')
  assert.equal(keyCaptureAriaLabel('en', 'New window', 'Ctrl+N'), 'New window: Ctrl+N, click to rebind')

  const source = read('src/renderer/src/keybinding-settings.tsx')
  assert.match(source, /aria-label=\{keyCaptureAriaLabel\(\n\s+language,\n\s+keybindingRowLabel\(row, language\),\n\s+keybindingDisplay\(row\) \?\? t\('keys\.none'\)\n\s+\)\}/)
  assert.match(source, /data-armed=\{armed === row\.id \? 'true' : undefined\}/)
  assert.match(source, /if \(event\.key === 'Escape'\) \{\n\s+setArmed\(null\)/)

  const css = read('src/renderer/src/styles.css')
  const armed = rule(css, ".ghost.key-capture[data-armed='true']")
  assert.match(armed, /background:\s*var\(--accent-wash\)/)
  assert.match(armed, /border-color:\s*var\(--accent\)/)
  // The armed wash has to survive a pointer that is still resting on the button: the hover rule is
  // (0,3,0), so the armed selector names both classes to tie it and must sit after it in the file.
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const hoverAt = clean.indexOf('.ghost:hover:not(:disabled)')
  const armedAt = clean.indexOf(".ghost.key-capture[data-armed='true']")
  assert.ok(hoverAt >= 0, 'the ghost hover rule is gone')
  assert.ok(armedAt > hoverAt, 'the armed rule sits before the ghost hover rule and loses the wash on hover')
})

test('B12: the right column names the current pane in an h2 on both wide and narrow layouts', () => {
  const settings = read('src/renderer/src/settings.tsx')
  assert.match(settings, /className="settings-main"/)
  assert.match(settings, /<h2 className="settings-pane-title">\{t\(currentPane\.label\)\}<\/h2>/)
  assert.ok(!/<h3 className="settings-pane-title">/.test(settings), 'the pane name must not use h3')
  const mainAt = settings.indexOf('className="settings-main"')
  const titleAt = settings.indexOf('className="settings-pane-title"')
  const panesAt = settings.indexOf('className="settings-panes"')
  assert.ok(mainAt >= 0 && mainAt < titleAt && titleAt < panesAt, 'pane name is not at the top of the right column')

  const css = read('src/renderer/src/styles.css')
  const title = rule(css, '.settings-pane-title')
  assert.match(title, /font-size:\s*calc\(15px \* var\(--font-scale\)\)/)
  assert.match(title, /font-weight:\s*600/)
  assert.ok(!/(?:^|[;\s])height\s*:/.test(title), 'the pane title must not add a height rule')
  const narrow = /@media \(max-width: 860px\)\s*\{([\s\S]*?)\n\}/.exec(css)
  assert.ok(narrow, 'missing the narrow settings media query')
  // Narrow: the heading stays as one compact visible line beside the page reset action (#260).
  assert.match(narrow[1], /\.settings-pane-title\s*\{\s*display:\s*block;/)
  assert.ok(!/\.settings-pane-title\s*\{[^}]*display:\s*none/.test(narrow[1]), 'narrow must not hide the pane name')
  assert.match(narrow[1], /\.settings-pane-head\s*\{[^}]*display:\s*flex/)
  assert.match(narrow[1], /\.settings-pane-head-row\s*\{[^}]*justify-content:\s*space-between/)
})

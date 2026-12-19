import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

/**
 * @kind regression
 *
 * Settings page cut 9 (#254): text-size follow-through (C1) and scroll-edge cues (C2).
 *
 * C1: every control and row box scales with the text-size setting through one floored factor
 * (`--ui-scale: max(1, var(--font-scale))`), so 80% and 90% keep the 100% box and only larger
 * settings grow it. The rules carry `min-height` / `min-width` rather than `height`, leaving the
 * 100% `height` declarations as the single source the row-unit table reads.
 *
 * C2: the panes box grows two fade overlays that are shown only while content hides past that edge,
 * and the pane scrollbar's thumb widens from 4px to 8px on hover with existing tokens.
 */

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const clean = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** The body of the rule whose selector list contains `selector`, whitespace collapsed. */
const ruleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp('(?:^|\\}|\\,)\\s*' + escaped + '\\s*(?:,[^{}]*)?\\{([^{}]*)\\}')
  const match = pattern.exec(clean(css))
  assert.ok(match, `missing CSS rule: ${selector}`)
  return match[1].replace(/\s+/g, ' ').trim()
}

const hasHeightDeclaration = (body: string): boolean => /(?:^|[;\s])height\s*:/.test(body)

const STYLES = 'src/renderer/src/styles.css'
const SETTINGS = 'src/renderer/src/settings.tsx'

test('C1: one floored scale factor drives every control box, so <=100% never shrinks it', () => {
  const css = read(STYLES)
  const definitions = [...clean(css).matchAll(/--ui-scale\s*:\s*([^;]+);/g)].map((m) => m[1].trim())
  assert.deepEqual(definitions, ['max(1, var(--font-scale))'], '--ui-scale must be defined once as max(1, var(--font-scale))')

  const scaled: Array<[string, RegExp]> = [
    ['.settings-dialog .ghost', /min-height:\s*calc\(34px \* var\(--ui-scale\)\)/],
    ['.settings-dialog .settings-nav .settings-search', /min-height:\s*calc\(36px \* var\(--ui-scale\)\)/],
    ['.settings-dialog .settings-pane .field', /min-height:\s*calc\(64px \* var\(--ui-scale\)\)/],
    ['.settings-dialog .settings-pane .field > input', /min-height:\s*calc\(36px \* var\(--ui-scale\)\)/],
    ['.settings-dialog .settings-pane .field > textarea', /min-height:\s*calc\(88px \* var\(--ui-scale\)\)/],
    ['.settings-dialog .key-list li', /min-height:\s*calc\(58px \* var\(--ui-scale\)\)/],
    ['.settings-dialog .switch-hit', /width:\s*calc\(36px \* var\(--ui-scale\)\);\s*min-height:\s*calc\(20px \* var\(--ui-scale\)\)/],
  ]
  for (const [selector, expected] of scaled) {
    const body = ruleBody(css, selector)
    assert.match(body, expected, `${selector} does not scale its box from --ui-scale`)
    assert.ok(!hasHeightDeclaration(body), `${selector} must scale through min-height, not add a height declaration`)
  }

  const checkbox = ruleBody(css, ".settings-dialog .settings-pane input[type='checkbox']")
  assert.match(checkbox, /min-height:\s*calc\(16px \* var\(--ui-scale\)\)/)
  assert.match(checkbox, /min-width:\s*calc\(16px \* var\(--ui-scale\)\)/)
  assert.ok(!hasHeightDeclaration(checkbox), 'checkbox scaling must not add a height declaration')

  const switchKnob = ruleBody(css, '.settings-dialog .switch-knob')
  assert.match(switchKnob, /width:\s*calc\(14px \* var\(--ui-scale\)\)/)
  assert.match(switchKnob, /min-height:\s*calc\(14px \* var\(--ui-scale\)\)/)
  assert.match(ruleBody(css, '.settings-dialog .switch'), /inset:\s*calc\(-12px \* var\(--ui-scale\)\) calc\(-4px \* var\(--ui-scale\)\)/)
  assert.match(ruleBody(css, '.settings-dialog .switch::before'), /inset:\s*calc\(12px \* var\(--ui-scale\)\) calc\(4px \* var\(--ui-scale\)\)/)
  assert.match(
    ruleBody(css, '.settings-dialog .switch.on .switch-knob'),
    /transform:\s*translateX\(calc\(16px \* var\(--ui-scale\)\)\)/,
    'the on-position travel must scale with the track or the knob leaves the track'
  )

  // The control column is sized for the longest select option (en "A new, empty Profile
  // (recommended)": 213px at 100% + 24px padding + 20px arrow + 5px) and grows with the text; the
  // clamp keeps a 40px label column on the forced 200% run so the row never overflows. field-wide
  // keeps its own split, and the narrow block uses the same floor over a 1fr control column.
  const column = ruleBody(css, '.settings-dialog .settings-pane .field:not(.field-wide)')
  assert.match(column, /grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, min\(calc\(264px \* var\(--ui-scale\)\), calc\(100% - 72px\)\)\)/)
  assert.ok(!hasHeightDeclaration(column), 'the column rule must not add a height declaration')
  const narrow = /@media \(max-width: 860px\)\s*\{([\s\S]*?)\n\}/.exec(clean(css))
  assert.ok(narrow, 'missing the narrow settings media query')
  assert.match(
    narrow[1].replace(/\s+/g, ' '),
    /\.settings-dialog \.settings-pane \.field:not\(\.field-wide\) \{ grid-template-columns: minmax\(0, 1fr\) minmax\(min\(calc\(264px \* var\(--ui-scale\)\), calc\(100% - 56px\)\), 1fr\); \}/,
    'the narrow control column must use the same 264px floor and keep the 200% clamp'
  )
  assert.match(
    ruleBody(css, '.settings-dialog .settings-pane .field > span'),
    /overflow-wrap:\s*anywhere/,
    'a label word wider than the grown column must wrap instead of running under the control'
  )
  assert.match(ruleBody(css, '.settings-dialog .ghost:not(.profiles-danger)'), /white-space:\s*nowrap/)
  assert.ok(
    !ruleBody(css, '.ghost.profiles-danger').includes('nowrap'),
    'the danger button keeps its own wrapping rule'
  )
})

test('C1: the 100% height declarations the row-unit table reads are untouched', () => {
  const css = read(STYLES)
  const shared = /(?:^|\})\s*\.ghost,\s*\.primary,\s*\.field-control\s*\{([^{}]*)\}/.exec(clean(css))
  assert.ok(shared, 'missing the shared .ghost/.primary/.field-control rule')
  assert.match(shared[1].replace(/\s+/g, ' '), /height:\s*34px/)
  assert.match(ruleBody(css, '.settings-nav .settings-search'), /height:\s*36px/)
  assert.match(ruleBody(css, '.settings-nav .settings-nav-item'), /height:\s*36px/)
  assert.match(ruleBody(css, '.settings-nav .settings-nav-select'), /height:\s*36px/)
  assert.match(ruleBody(css, '.settings-pane .field > input'), /height:\s*36px/)
  assert.match(ruleBody(css, '.settings-pane .field'), /min-height:\s*64px/)
})

test('C1: 130% and 140% controls clear the 2.75em floor and 100%/80% stay at 36px', () => {
  const base = 36
  const emBase = 2.75 * 13
  assert.ok(base >= emBase, `a 36px box is ${base}px at 100%, below the 2.75em (${emBase}px) floor`)
  for (const scale of [0.8, 0.9, 1]) {
    const box = base * Math.max(1, scale)
    assert.equal(box, 36, `${scale * 100}% must keep the 36px box, got ${box}`)
  }
  for (const scale of [1.3, 1.4]) {
    const box = base * Math.max(1, scale)
    const floor = emBase * scale
    assert.ok(box >= floor, `${scale * 100}% control is ${box}px, below 2.75em = ${floor}px`)
    assert.ok(box > 36, `${scale * 100}% control must grow past 36px, got ${box}`)
  }

  // Select inner text box: the column minus 1px border each side, 12px padding each side and the
  // 20px native arrow. The en option is 213px at 100% and scales with the text. 100% now fits too.
  const option = 213
  const inner = (column: number): number => column - 46
  assert.ok(inner(264) >= option, `100% select inner ${inner(264)}px clips the ${option}px option`)
  for (const scale of [1.3, 1.4]) {
    const column = 264 * scale
    const text = option * scale
    assert.ok(inner(column) >= text, `${scale * 100}% select inner ${inner(column)}px clips the ${text.toFixed(1)}px option`)
  }
  // Forced 200% on a 700px window: the row is 538px, the 528px column is clamped to 482px, and the
  // 436px inner box still holds the 426px option while the label keeps 40px.
  const clamped = 538 - 56
  assert.ok(inner(clamped) >= option * 2, `200% clamped inner ${inner(clamped)}px clips the ${option * 2}px option`)
  assert.equal(538 - clamped - 16, 40, 'the 200% clamp must leave a 40px label column')
})

test('C2: the fades are siblings of the scroller and their visibility comes from the scroll geometry', () => {
  const settings = read(SETTINGS)
  const shellAt = settings.indexOf('className="settings-panes-shell"')
  const panesAt = settings.indexOf('className="settings-panes"')
  const topAt = settings.indexOf('className="settings-scroll-fade settings-scroll-fade-top"')
  const bottomAt = settings.indexOf('className="settings-scroll-fade settings-scroll-fade-bottom"')
  assert.ok(shellAt >= 0 && panesAt > shellAt, 'the panes box is not wrapped in the fade shell')
  assert.ok(topAt > panesAt && bottomAt > topAt, 'the fades must sit after the scroller, not inside it')
  assert.match(settings, /className="settings-scroll-fade settings-scroll-fade-top"\s+data-visible=\{scrollEdges\.top \? 'true' : 'false'\}/)
  assert.match(settings, /className="settings-scroll-fade settings-scroll-fade-bottom"\s+data-visible=\{scrollEdges\.bottom \? 'true' : 'false'\}/)
  assert.match(settings, /aria-hidden="true"\s+className="settings-scroll-fade settings-scroll-fade-top"/)
  assert.match(settings, /aria-hidden="true"\s+className="settings-scroll-fade settings-scroll-fade-bottom"/)

  // The edge condition: top only while scrolled away from the top, bottom only while content remains
  // below the fold; a pane with no overflow (room === 0) satisfies neither.
  assert.match(settings, /const room = root\.scrollHeight - root\.clientHeight/)
  assert.match(settings, /const top = root\.scrollTop > 1/, 'the top fade must require scrollTop > 1, not merely a rendered pane')
  assert.match(settings, /const bottom = room - root\.scrollTop > 1/, 'the bottom fade must require content below the fold')
  assert.match(settings, /root\.addEventListener\('scroll', measure, \{ passive: true \}\)/)
  assert.match(settings, /new ResizeObserver\(measure\)/)
  assert.match(settings, /observer\.observe\(root\)/)
  assert.match(settings, /observer\.observe\(content\)/)
  assert.match(settings, /\}, \[open, current\]\)/, 'the edge measurement must re-run when the pane changes')
})

test('C2: the fades paint the pane colour above the cards without taking pointer events', () => {
  const css = read(STYLES)
  const shell = ruleBody(css, '.settings-panes-shell')
  assert.match(shell, /position:\s*relative/)
  assert.match(shell, /display:\s*flex; flex-direction:\s*column/)
  assert.match(shell, /min-height:\s*0/)

  const fade = ruleBody(css, '.settings-scroll-fade')
  assert.match(fade, /position:\s*absolute/)
  assert.match(fade, /pointer-events:\s*none/)
  assert.match(fade, /opacity:\s*0/)
  assert.match(fade, /transition:\s*opacity var\(--motion-fast\) var\(--motion-ease\)/)
  assert.match(fade, /padding-top:\s*24px/)
  assert.ok(!hasHeightDeclaration(fade), 'the fade must not add a height declaration outside row-units')
  assert.ok(
    !/(?:^|[;\s])z-index\s*:/.test(fade),
    'the fade paints above the scroller as the following positioned sibling; a z-index would make it a page-layers entry'
  )
  assert.match(fade, /right:\s*14px/, 'the fade must stop at the widest scrollbar track, not wash the thumb')

  const top = ruleBody(css, '.settings-scroll-fade-top')
  assert.match(top, /top:\s*0/)
  assert.match(top, /linear-gradient\(to bottom, var\(--surface-secondary\), transparent\)/)
  const bottom = ruleBody(css, '.settings-scroll-fade-bottom')
  assert.match(bottom, /bottom:\s*0/)
  assert.match(bottom, /linear-gradient\(to top, var\(--surface-secondary\), transparent\)/)
  assert.match(ruleBody(css, ".settings-scroll-fade[data-visible='true']"), /opacity:\s*1/)
})

test('C2: reduced motion is the single existing block, and the fade only animates opacity', () => {
  const css = read(STYLES)
  const blocks = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{/g)]
  assert.equal(blocks.length, 1, 'the stylesheet must keep exactly one reduced-motion block')
  const block = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)
  assert.ok(block, 'missing the reduced-motion block')
  assert.match(block[1], /transition-duration:\s*var\(--motion-off\)\s*!important/)
  assert.match(block[1], /\*::before/, 'the reduce block must reach pseudo-elements')
  const fade = ruleBody(css, '.settings-scroll-fade')
  assert.ok(!/transition:[^;]*\b(width|height|padding|margin|top|bottom)\b/.test(fade), 'the fade transition must stay composited')
})

test('C2: the pane scrollbar is 4px at rest and 8px on hover, from existing tokens only', () => {
  const css = read(STYLES)
  const root = ruleBody(css, ':root')
  assert.match(root, /--hover-strong:/)
  assert.match(root, /--border-strong:/)

  assert.match(ruleBody(css, '.settings-panes::-webkit-scrollbar'), /width:\s*10px/)
  assert.match(ruleBody(css, '.settings-panes:hover::-webkit-scrollbar'), /width:\s*14px/)
  const thumb = ruleBody(css, '.settings-panes::-webkit-scrollbar-thumb')
  assert.match(thumb, /background:\s*var\(--hover-strong\)/)
  assert.match(thumb, /border:\s*3px solid transparent/)
  assert.match(thumb, /background-clip:\s*content-box/)
  const hover = ruleBody(css, '.settings-panes:hover::-webkit-scrollbar-thumb')
  assert.match(hover, /background-color:\s*var\(--border-strong\)/)
  assert.ok(!/(?:^|[;\s])background\s*:/.test(hover), 'a background shorthand resets background-clip and fills the whole track')
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|\brgba?\(/.test(thumb + hover), 'scrollbar rules must use tokens, not colour literals')

  const visible = (track: number, border: number): number => track - border * 2
  assert.equal(visible(10, 3), 4, 'rest thumb must be 4px')
  assert.equal(visible(14, 3), 8, 'hover thumb must be 8px')
})

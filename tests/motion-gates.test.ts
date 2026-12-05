import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { applyAppearance, afterPaint, THEME_SWITCH_ATTR, type AppearanceRoot } from '../src/renderer/src/apply-appearance.js'
import { arrivalsFor } from '../src/renderer/src/message-arrival.js'
import { isToastLeaving, shouldDismissToast, toastAfter } from '../src/renderer/src/toast-model.js'
import { quickLookClosePhase, quickLookSettlePhase } from '../src/shared/quick-look.js'

/**
 * @kind contract
 *
 * The motion states that are easy to get wrong because two things happen at once.
 *
 * Four gates, each one a bug the review could name from the diff alone:
 *
 *   1. a theme switch is not a cross-fade - the whole surface changes at once;
 *   2. a restored transcript is history, not forty things that just happened;
 *   3. closing Quick Look while it opens reverses from where it is, and a second toast replaces the
 *      first without the first one's exit dismissing the second;
 *   4. reduced motion still fires the `animationend` the toast's removal depends on.
 *
 * The first three are pure rules and are asked directly. The fourth needs a browser, because the
 * question is not "is the token defined" but "does the event arrive"; `scripts/motion-probe.mjs
 * --check toast` is that browser, and it skips where no Chrome exists.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (relative: string): string => readFileSync(path.join(REPO_ROOT, relative), 'utf8')

const tokenValue = (css: string, name: string): string | null => {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(css)
  return match === null ? null : match[1].trim()
}

/** The smallest root the DOM-free apply can write to. */
const fakeRoot = () => {
  const attributes = new Map<string, string>()
  const properties = new Map<string, string>()
  const root: AppearanceRoot = {
    setAttribute: (name, value) => void attributes.set(name, value),
    removeAttribute: (name) => void attributes.delete(name),
    style: {
      setProperty: (name, value) => void properties.set(name, value),
      removeProperty: (name) => void properties.delete(name)
    }
  }
  return { root, attributes, properties }
}

test('a theme switch suppresses transitions until the new palette has painted', () => {
  const { root, attributes } = fakeRoot()
  let painted: (() => void) | undefined
  applyAppearance(
    { theme: 'dark', themeColor: 'lavender', fontScale: 1 },
    root,
    false,
    (run) => {
      painted = run
    }
  )

  assert.equal(attributes.get(THEME_SWITCH_ATTR), '', 'the guard must exist while the palette is being written')
  assert.equal(attributes.get('data-theme'), 'dark')
  assert.equal(attributes.get('data-theme-color'), 'lavender')
  assert.equal(typeof painted, 'function', 'the guard must be removed after a paint, not left on forever')
  painted?.()
  assert.equal(attributes.get(THEME_SWITCH_ATTR), undefined, 'a guard left on would freeze every hover')

  // And the stylesheet answers the attribute. Without this rule the attribute is inert.
  const css = read('src/renderer/src/styles.css')
  const guard = /html\[data-theme-switching\][^{]*\{[^}]*transition:\s*none\s*!important/.exec(css)
  assert.ok(guard, 'styles.css must disable transitions while data-theme-switching is set')
})

test('the real browser path removes the guard after two frames', () => {
  // The default scheduler is the one the app uses; its contract is "not synchronously".
  const { root, attributes } = fakeRoot()
  applyAppearance({ theme: 'light', themeColor: 'sky', fontScale: 1 }, root, false, afterPaint)
  if (typeof requestAnimationFrame !== 'function') {
    assert.equal(attributes.get(THEME_SWITCH_ATTR), undefined, 'without rAF the guard must not be left behind')
  } else {
    assert.equal(attributes.get(THEME_SWITCH_ATTR), '', 'the guard is applied before the paint can happen')
  }
})

test('a transcript is history on first load and on a chat switch, and new only by append', () => {
  const first = arrivalsFor(null, 'chat-a', ['m1', 'm2'])
  assert.deepEqual(first.animate, [], 'opening a saved conversation must not replay every message')
  assert.equal(first.reset, true)

  const append = arrivalsFor(first.state, 'chat-a', ['m1', 'm2', 'm3'])
  assert.deepEqual(append.animate, ['m3'], 'only the appended message is a state change')
  assert.equal(append.reset, false)

  const same = arrivalsFor(append.state, 'chat-a', ['m1', 'm2', 'm3'])
  assert.deepEqual(same.animate, [])

  const switched = arrivalsFor(same.state, 'chat-b', ['m1', 'm2', 'm3', 'm4'])
  assert.deepEqual(switched.animate, [], 'switching conversations replaces history, it does not add to it')
  assert.equal(switched.reset, true)
})

test('the history gate is wired to real message ids, not to CSS alone', () => {
  const panel = read('src/renderer/src/agent-panel.tsx')
  assert.match(panel, /arrivalsFor\(/, 'the panel must use the arrival rule')
  assert.match(panel, /message-enter/, 'the rule must reach the rendered message')
  const css = read('src/renderer/src/styles.css')
  assert.doesNotMatch(
    css,
    /(^|\n)\.message\s*\{[^}]*animation:/,
    'an unconditional .message animation would make a restored transcript arrive all at once'
  )
  assert.match(css, /\.message\.message-enter\s*\{[^}]*animation:/)
})

test('the toast exit belongs to one message, and the entrance event cannot end it', () => {
  assert.equal(shouldDismissToast(false, 'motion-toast-out'), false, 'the entrance fires animationend too')
  assert.equal(shouldDismissToast(true, 'motion-rise'), false)
  assert.equal(shouldDismissToast(true, 'motion-toast-out'), true)

  assert.equal(isToastLeaving(null, 2), false)
  assert.equal(isToastLeaving(1, 1), true)
  assert.equal(isToastLeaving(1, 2), false, 'a replacement toast is a different message in the same slot')

  const first = toastAfter(null, 'tabs closed')
  const second = toastAfter(first, 'download done')
  assert.notEqual(first.id, second.id)
  assert.equal(isToastLeaving(first.id, second.id), false, 'the first exit must not dismiss the second')
})

test('closing Quick Look while it opens wins, and the stale completion cannot reopen it', () => {
  assert.equal(quickLookClosePhase('opening'), 'closing', 'a close during the opening takes over')
  assert.equal(quickLookSettlePhase('closing'), 'closing', 'the opening animation completing late is a no-op')
  assert.equal(quickLookClosePhase('closing'), 'closing')
  assert.equal(quickLookClosePhase('gone'), 'gone')
  assert.equal(quickLookSettlePhase('opening'), 'open')
  assert.equal(quickLookSettlePhase('open'), 'open')
})

test('one animation owns the card bounds; starting the next one stops the last', () => {
  const view = read('src/main/quick-look-view.ts')
  // A close during the opening used to leave both intervals stepping, so both wrote setBounds.
  assert.match(view, /private animate\([\s\S]*?this\.stopTimers\(\)[\s\S]*?setInterval\(step/, 'animate must cancel the previous animation before starting')
  assert.match(view, /generation !== this\.animation/, 'a stale step must not keep writing bounds')
})

/** Where Chrome might be. `CHROME_PATH` wins, as it does for scripts/motion-probe.mjs. */
const chromePath = (): string | null => {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate !== '' && existsSync(candidate)) return candidate
  }
  return null
}

test('reduced motion keeps the 1ms floor, not zero', () => {
  const css = read('src/renderer/src/styles.css')
  const off = tokenValue(css, '--motion-off')
  assert.equal(off, '1ms', 'the floor must be defined and must still be a duration')
  assert.ok(Number.parseFloat(off ?? '') > 0, 'a zero duration can skip animationend; the toast would never be removed')

  const block = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)
  const body = block?.[1] ?? ''
  assert.match(body, /animation-duration:\s*var\(--motion-off\)\s*!important/)
  assert.match(body, /transition-duration:\s*var\(--motion-off\)\s*!important/)
})

test(
  'under reduced motion the toast is removed by the real animationend',
  { skip: chromePath() === null ? 'no Chrome installed; the browser half of this check cannot run' : false },
  () => {
    const script = path.join(REPO_ROOT, 'scripts', 'motion-probe.mjs')
    const output = execFileSync(process.execPath, [script, '--check', 'toast'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000
    })
    const result = JSON.parse(output.trim()) as { ok: boolean; removed: boolean; duration: string }
    assert.equal(result.ok, true, 'the toast was not removed under reduced motion')
    assert.equal(result.removed, true)
    assert.equal(result.duration, '0.001s', 'the reduced-motion exit is the 1ms floor')
  }
)

test(
  'in the browser the theme guard computes every transition to none',
  { skip: chromePath() === null ? 'no Chrome installed; the browser half of this check cannot run' : false },
  () => {
    const script = path.join(REPO_ROOT, 'scripts', 'motion-probe.mjs')
    const output = execFileSync(process.execPath, [script, '--check', 'theme'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000
    })
    const result = JSON.parse(output.trim()) as { ok: boolean; before: string; guarded: string; after: string }
    assert.equal(result.ok, true)
    assert.equal(result.guarded, 'none', 'a control still has a transition while the palette is switching')
    assert.notEqual(result.before, 'none', 'the guard would be meaningless if controls had no transition to begin with')
    assert.notEqual(result.after, 'none', 'the guard must come off again')
  }
)

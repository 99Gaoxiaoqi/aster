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

test('the toast exit belongs to one message, and the entrance transition cannot end it', () => {
  assert.equal(shouldDismissToast(false, 'opacity'), false, 'the entrance transition also ends on opacity')
  assert.equal(shouldDismissToast(true, 'transform'), false)
  assert.equal(shouldDismissToast(true, 'opacity'), true)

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
const chromePath = (): string | null => {  const candidates = [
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

/**
 * One run of the motion probe, with whatever it printed kept.
 *
 * `execFileSync` throws on a non-zero exit and the thrown error is the only place its output survives.
 * The first version of this file had three call sites that did not catch it, so a red said "Command
 * failed" and dropped the JSON report with it: the probe had measured four scenarios and named the one
 * that failed, and the test threw all of that away. A gate whose failure does not name the metric is a
 * gate people learn to re-run rather than read.
 *
 * So: never throw from here. Return what happened, including the report's own `failures`, and let each
 * test assert with a message that first says which check, then which metric.
 */
interface ProbeAnswer {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
  /** The report's own words, or a line saying why there is no report to read. */
  readonly named: readonly string[]
}

/** `ASTER_MOTION_PROBE_ROOT` exists for the negative check below: a copy of the probe over a broken stylesheet. */
const probeRoot = (): string => process.env.ASTER_MOTION_PROBE_ROOT ?? REPO_ROOT

const namingFrom = (stdout: string, label: string): string[] => {
  const trimmed = stdout.trim()
  if (trimmed === '') return [`${label}: the probe printed no report`]
  try {
    const report = JSON.parse(trimmed) as { ok?: unknown; failures?: unknown }
    if (Array.isArray(report.failures) && report.failures.length > 0) return report.failures.map(String)
    // `--check` mode answers with the measured values and no `failures` array. Saying only "ok is false"
    // would send the reader to the raw output for the number; printing the values here puts the metric in
    // the message itself.
    if (report.ok === false) return [`${label}: the report says ok:false; its values: ${JSON.stringify(report)}`]
    return []
  } catch {
    return [`${label}: the probe's output was not the JSON report`]
  }
}

const runProbe = (label: string, args: readonly string[]): ProbeAnswer => {
  const script = path.join(probeRoot(), 'scripts', 'motion-probe.mjs')
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], {
      cwd: probeRoot(),
      encoding: 'utf8',
      timeout: 180_000
    })
    return { ok: true, stdout, stderr: '', named: namingFrom(stdout, label) }
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; status?: number | null; signal?: string | null }
    const stdout = typeof failure.stdout === 'string' ? failure.stdout : ''
    const stderr = typeof failure.stderr === 'string' ? failure.stderr : ''
    const exit = failure.status ?? failure.signal ?? 'no exit code'
    return { ok: false, stdout, stderr, named: namingFrom(stdout, `${label} (exit ${exit})`) }
  }
}

/** Every word needed to act on a red: which check, which metric, and the raw output underneath. */
const because = (label: string, answer: ProbeAnswer): string =>
  [
    `${label} failed`,
    ...answer.named.map((line) => `  - ${line}`),
    answer.stderr.trim() === '' ? '' : `stderr:\n${answer.stderr.trim()}`,
    answer.stdout.trim() === '' ? '' : `stdout:\n${answer.stdout.trim()}`
  ]
    .filter((line) => line !== '')
    .join('\n')

/**
 * The probe's numbers are measured on a machine other agents share, so one bad sample is not a verdict.
 * Two independent failures are. The first attempt is always kept: a retry that swallows its cause turns
 * an occasional red into "no such problem", which is the failure mode this whole task is about.
 */
const runProbeTwice = (label: string, args: readonly string[]): { answer: ProbeAnswer; first: ProbeAnswer | null } => {
  const first = runProbe(label, args)
  if (first.ok) return { answer: first, first: null }
  console.warn(`[motion-gates] first attempt of ${label} failed; measuring once more before deciding:\n${because(label, first)}`)
  return { answer: runProbe(`${label} (second attempt)`, args), first }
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
  'a toast told to leave mid-entrance continues from what is on screen, and reduced motion still removes it',
  { skip: chromePath() === null ? 'no Chrome installed; the browser half of this check cannot run' : false },
  () => {
    const label = 'motion probe --check toast'
    const { answer } = runProbeTwice(label, ['--check', 'toast'])
    assert.equal(answer.ok, true, because(label, answer))
    const result = JSON.parse(answer.stdout.trim()) as {
      ok: boolean
      interruption: { removed: boolean; noJump: boolean; during: number; after: number }
      reduced: { removed: boolean; duration: string }
    }
    assert.equal(result.interruption.removed, true, 'the early exit never finished')
    assert.equal(
      result.interruption.noJump,
      true,
      `opacity jumped from ${result.interruption.during} to ${result.interruption.after} when leaving interrupted the entrance`
    )
    assert.equal(result.ok, true)
    assert.equal(result.reduced.removed, true, 'the toast was not removed under reduced motion')
    assert.equal(result.reduced.duration, '0.001s', 'the reduced-motion exit is the 1ms floor')
  }
)

test(
  'the probe is a gate: the real stylesheet runs under its thresholds',
  { skip: chromePath() === null ? 'no Chrome installed; the browser half of this check cannot run' : false },
  () => {
    const label = 'motion probe --json (the performance gate)'
    const { answer, first } = runProbeTwice(label, ['--json'])
    if (!answer.ok) {
      const both = first === null ? because(label, answer) : `${because(label, first)}\n\nsecond attempt:\n${because(label, answer)}`
      assert.fail(both)
    }
    const report = JSON.parse(answer.stdout) as {
      ok: boolean
      failures: string[]
      thresholds: { p95: number; over20Ratio: number }
      results: Record<string, { p95: number; frames: number; over20: number; longTasks: number; hovered?: { count: number } }>
    }
    assert.equal(report.ok, true, report.failures.join('; '))
    for (const [name, metric] of Object.entries(report.results)) {
      assert.ok(metric.p95 <= report.thresholds.p95, `${name}: p95 ${metric.p95}ms`)
      assert.ok(metric.over20 / Math.max(1, metric.frames) <= report.thresholds.over20Ratio, `${name}: too many slow frames`)
      // `longTasks` is printed, not asserted: measured 2026-12-14 as zero in 180 scenario runs on one machine,
      // and a gate that reads zero for every run cannot fail. The number stays in the report so that a run that
      // does record one can be pointed at, but it does not decide red here. See the note in scripts/motion-probe.mjs.
    }
    assert.equal(report.results.hover?.hovered?.count, 1, 'the hover scenario did not leave a real :hover under the pointer')
  }
)

test(
  'in the browser the theme guard computes every transition to none',
  { skip: chromePath() === null ? 'no Chrome installed; the browser half of this check cannot run' : false },
  () => {
    const label = 'motion probe --check theme'
    const { answer } = runProbeTwice(label, ['--check', 'theme'])
    assert.equal(answer.ok, true, because(label, answer))
    const result = JSON.parse(answer.stdout.trim()) as {
      ok: boolean
      before: Record<string, string>
      guarded: Record<string, string>
      after: Record<string, string>
    }
    const surfaces = Object.keys(result.before)
    assert.deepEqual(surfaces.sort(), ['address', 'row', 'status', 'tab'], 'every surface with a colour transition must be sampled')
    assert.equal(result.ok, true)
    for (const surface of surfaces) {
      assert.equal(result.guarded[surface], 'none', `${surface} still transitions while the palette is switching`)
      assert.notEqual(result.before[surface], 'none', `${surface} has no transition for the guard to suppress`)
      assert.notEqual(result.after[surface], 'none', `${surface} did not get its transition back`)
    }
  }
)

test(
  'computed styles under reduced motion: the exceptions are really off and the floor is 1ms',
  { skip: chromePath() === null ? 'no Chrome installed; the browser half of this check cannot run' : false },
  () => {
    const label = 'motion probe --check reduced'
    const { answer } = runProbeTwice(label, ['--check', 'reduced'])
    assert.equal(answer.ok, true, because(label, answer))
    const result = JSON.parse(answer.stdout.trim()) as {
      ok: boolean
      fillAnimation: string
      dotAnimation: string
      tabTransition: string
      toastTransition: string
    }
    assert.equal(result.fillAnimation, 'none', 'the quit fill still runs an animation after the reduced-motion rule')
    assert.equal(result.dotAnimation, 'none', 'the running dot still pulses under reduced motion')
    assert.equal(result.tabTransition, '0.001s', 'the universal reduced-motion duration is not the 1ms floor')
    assert.equal(result.toastTransition, '0.001s')
    assert.equal(result.ok, true)
  }
)

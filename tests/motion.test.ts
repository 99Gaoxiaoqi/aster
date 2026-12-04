import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { MOTION_MS } from '../src/shared/motion.js'
import { QUIT_HOLD_MS } from '../src/main/quit-hold.js'
import type { CheckResult } from '../scripts/check-tokens.mjs'

/**
 * @kind contract
 *
 * One motion vocabulary, held in two languages.
 *
 * The stylesheet is where a duration is used, and `shared/motion.ts` is where it is known by JS: the
 * Quick Look card steps a native view and cannot read a CSS variable, so it needs the same numbers.
 * Two copies of one number drift the day one of them is edited, which is why the numbers are compared
 * here rather than trusted.
 *
 * The second half is the gate: a transition written with `200ms` or with `width` must go red, because
 * those are exactly the two ways a motion system stops being one system and starts costing frames.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const STYLES = path.join(REPO_ROOT, 'src', 'renderer', 'src', 'styles.css')
const readStyles = (): string => readFileSync(STYLES, 'utf8')

type Checker = {
  checkCss: (css: string, lineOffset?: number) => CheckResult
}

let cached: Checker | null = null
const checker = async (): Promise<Checker> => {
  if (!cached) {
    const url = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'check-tokens.mjs')).href
    cached = (await import(url)) as Checker
  }
  return cached
}

const motionViolations = async (css: string): Promise<CheckResult['violations']> =>
  (await checker()).checkCss(css).violations.filter(
    (violation) => violation.rule === 'motion-duration' || violation.rule === 'motion-layout'
  )

const tokenValue = (css: string, name: string): string | null => {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(css)
  return match === null ? null : match[1].trim()
}

test('the stylesheet and shared/motion.ts define the same five durations', () => {
  const css = readStyles()
  const steps: Array<keyof typeof MOTION_MS> = ['instant', 'fast', 'hover', 'base', 'slow']
  for (const step of steps) {
    assert.equal(
      tokenValue(css, `--motion-${step}`),
      `${MOTION_MS[step]}ms`,
      `--motion-${step} and MOTION_MS.${step} have drifted; the Quick Look card would move on another clock`
    )
  }
})

test('the internal pages carry the same five durations as the shell', () => {
  // history/bookmarks/downloads are their own documents and cannot load styles.css, so their token
  // blocks repeat the tiers. Two occurrences: PAGE_TOKENS and the history page's block.
  const source = readFileSync(path.join(REPO_ROOT, 'src', 'main', 'index.ts'), 'utf8')
  const steps: Array<keyof typeof MOTION_MS> = ['instant', 'fast', 'hover', 'base', 'slow']
  for (const step of steps) {
    const values = [...source.matchAll(new RegExp(`--motion-${step}:\\s*(\\d+)ms`, 'g'))].map((match) => match[1])
    assert.equal(values.length, 2, `expected PAGE_TOKENS and the history page to declare --motion-${step}`)
    for (const value of values) {
      assert.equal(value, String(MOTION_MS[step]), `--motion-${step} is ${value}ms in a page but ${MOTION_MS[step]}ms in MOTION_MS`)
    }
  }
  assert.equal(
    [...source.matchAll(/--motion-ease:\s*cubic-bezier\(([^)]+)\)/g)].length,
    2,
    'both page token blocks must carry the standard curve'
  )
})

test('the quit fill is exactly as long as the hold it illustrates', () => {
  assert.equal(
    tokenValue(readStyles(), '--motion-hold'),
    `${QUIT_HOLD_MS}ms`,
    'the prompt would finish before the key fires, or sit full while nothing happens'
  )
})

test('the reduced-motion block collapses motion but keeps the quit prompt honest', () => {
  const css = readStyles()
  const block = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)
  assert.ok(block, 'no reduced-motion block: the system setting would be ignored')
  const body = block?.[1] ?? ''
  assert.match(body, /transition-duration:\s*var\(--motion-off\)\s*!important/)
  assert.match(body, /animation-duration:\s*var\(--motion-off\)\s*!important/)
  assert.match(body, /\*::before/, 'the override must reach pseudo-elements, not only elements')
  // The one animation that is information, not decoration: a static wash replaces elapsed time.
  assert.match(body, /\.quit-warning-fill\s*\{[^}]*animation:\s*none/)
})

test('the real stylesheet has no inline durations and no layout transitions', async () => {
  assert.deepEqual(await motionViolations(readStyles()), [], 'a motion rule was written outside the vocabulary')
})

test('a duration written inline is caught', async () => {
  const [violation] = await motionViolations('.x { transition: opacity 200ms ease; }')
  assert.equal(violation.rule, 'motion-duration')
  assert.match(violation.detail, /200ms/)
})

test('a layout property in a transition or a keyframe is caught', async () => {
  const transition = await motionViolations(
    '.x { transition: width var(--motion-base) var(--motion-ease); }'
  )
  assert.ok(
    transition.some((violation) => violation.rule === 'motion-layout' && violation.property === 'transition'),
    'a width transition must be red'
  )

  const keyframe = await motionViolations('@keyframes grow { from { height: 0; } to { height: 10px; } }')
  assert.ok(
    keyframe.some((violation) => violation.rule === 'motion-layout' && violation.property === 'height'),
    'a keyframe that animates height must be red'
  )

  const all = await motionViolations('.x { transition: all var(--motion-base) var(--motion-ease); }')
  assert.ok(all.some((violation) => violation.rule === 'motion-layout'), '`all` is the same defect with a broader name')
})

test('a token outside the vocabulary, or the hold token on a transition, is caught', async () => {
  const css = ':root { --motion-fast: 120ms; --motion-hold: 1000ms; }'
  const unknown = await motionViolations(`${css}\n.x { transition: opacity var(--motion-hol) var(--motion-ease); }`)
  assert.ok(unknown.some((violation) => /not part of the transition vocabulary/.test(violation.detail)))

  const hold = await motionViolations(`${css}\n.x { transition: opacity var(--motion-hold) var(--motion-ease); }`)
  assert.ok(hold.some((violation) => /not part of the transition vocabulary/.test(violation.detail)))

  // An allowed tier that the stylesheet forgot to define: the reference would render as no motion.
  const typo = await motionViolations(
    ':root { --motion-fast: 120ms; }\n.x { transition: opacity var(--motion-base); }'
  )
  assert.ok(typo.some((violation) => /not defined/.test(violation.detail)))
})

test('the vocabulary itself passes the gate', async () => {
  const css = [
    ':root {',
    '  --motion-fast: 120ms;',
    '  --motion-base: 180ms;',
    '  --motion-hold: 1000ms;',
    '  --motion-ease: cubic-bezier(0.2, 0.8, 0.2, 1);',
    '  --motion-ease-in: cubic-bezier(0.4, 0, 1, 1);',
    '}',
    '.x { transition: transform var(--motion-base) var(--motion-ease); }',
    '.y { animation: k var(--motion-hold) linear forwards; }',
    '@keyframes k { from { transform: scaleX(0); } to { transform: scaleX(1); } }'
  ].join('\n')
  assert.deepEqual(await motionViolations(css), [])
})

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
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

/**
 * Every declaration of `--motion-<name>` under `src/main`, with the file it is in.
 *
 * Scope: every `.ts` file under `src/main`, recursively - not "all of src/main". Today the two are the
 * same set (there is no `.html` or `.mjs` in that directory), but they are different promises. If a
 * stylesheet ever arrives as a `.html` template or an `.mjs` string in this directory, the gate has to
 * widen with it, and a gate whose scope is unstated is the one nobody widens. (Written without the
 * glob because a `*` and a `/` inside a block comment close it, which is how this note first landed.)
 *
 * Scanning only `index.ts` and scanning the directory look identical in the output when everyone
 * behaves: a page file that quietly declared its own `--motion-fast` would be invisible to the first
 * form and red on the second. The gate has to say which question it asked.
 */
const motionDeclarations = (name: string): Array<{ file: string; value: string }> => {
  const out: Array<{ file: string; value: string }> = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        walk(rel)
        continue
      }
      if (!entry.name.endsWith('.ts')) continue
      const text = readFileSync(path.join(REPO_ROOT, rel), 'utf8')
      for (const match of text.matchAll(new RegExp(`${name}\\s*:\\s*([^;]+);`, 'g'))) {
        out.push({ file: rel, value: match[1].trim() })
      }
    }
  }
  walk('src/main')
  return out
}

test('the internal pages declare the motion vocabulary once, and the values are the authority', () => {
  // Was "each duration appears exactly twice: PAGE_TOKENS and the history page". That rule was asking
  // for the copy: the history page prefixes PAGE_TOKENS now, so a second declaration is pure redundancy
  // kept alive by a gate. The rule is now "exactly once", over all eight names rather than the five
  // durations - the two curves and --motion-off were never even required to be copies, which made the old
  // gate looser than its "twice" suggested for three of the eight.
  const durations: Array<keyof typeof MOTION_MS> = ['instant', 'fast', 'hover', 'base', 'slow']
  for (const step of durations) {
    const found = motionDeclarations(`--motion-${step}`)
    assert.equal(found.length, 1, `--motion-${step} must be declared once under src/main, found ${found.length}`)
    assert.equal(found[0].file, 'src/main/protocol/page-tokens.ts', `--motion-${step} is declared in ${found[0].file}; the vocabulary lives in PAGE_TOKENS only`)
    assert.equal(
      found[0].value,
      `${MOTION_MS[step]}ms`,
      `--motion-${step} is ${found[0].value} but MOTION_MS.${step} is ${MOTION_MS[step]}ms - MOTION_MS is the authority, not styles.css`
    )
  }

  // No JS constant exists for these three, so their authority is the shell's stylesheet. That makes this
  // line **weaker than the one above, and it says so**: it compares a copy to a copy, so if styles.css
  // itself writes the wrong curve, both sides agree and this passes - only the five durations have a
  // single authority (`MOTION_MS`) to be right or wrong against. The day these three get a JS constant,
  // this line should compare to that instead; inventing MOTION_EASE/MOTION_OFF here would be a change to
  // shared's authority surface, which is a different commit.
  const shell = readStyles()
  for (const name of ['--motion-off', '--motion-ease', '--motion-ease-in']) {
    const found = motionDeclarations(name)
    assert.equal(found.length, 1, `${name} must be declared once under src/main, found ${found.length}`)
    assert.equal(found[0].file, 'src/main/protocol/page-tokens.ts', `${name} is declared in ${found[0].file}; the vocabulary lives in PAGE_TOKENS only`)
    assert.equal(found[0].value, tokenValue(shell, name), `${name} in a page is ${found[0].value}, the shell says ${tokenValue(shell, name)}`)
  }
});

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

/**
 * The change type -> token map, checked against the rules that actually do the work.
 *
 * `docs/motion.md` names a token for each kind of change. That table used to be prose: the agent panel
 * said `slow` in the document and `base` in the stylesheet, and nothing failed. This gate reads the
 * declaration out of the rule that owns the change, so a token cannot move in one file alone.
 */
const declarationsFor = (css: string, selector: string): string[] => {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
  const wanted = selector.replace(/\s+/g, ' ').trim()
  const blocks = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  return blocks
    .filter((block) =>
      (block[1] ?? '')
        .split(',')
        .map((part) => part.trim().replace(/\s+/g, ' '))
        .includes(wanted)
    )
    .map((block) => block[2] ?? '')
}

const CHANGE_TO_TOKEN: ReadonlyArray<{
  readonly change: string
  readonly selector: string
  readonly needle: string
}> = [
  { change: 'hover / release', selector: 'button', needle: 'transform var(--motion-hover)' },
  { change: 'press down', selector: 'button:not(:disabled):active', needle: 'transition-duration: var(--motion-instant)' },
  { change: 'row slide', selector: '.sidebar-scroll.motion-live .tab', needle: 'transform var(--motion-hover)' },
  { change: 'row fade', selector: '.sidebar-scroll.motion-live .tab', needle: 'opacity var(--motion-base)' },
  { change: 'dialog enter', selector: '.dialog', needle: 'animation: motion-pop var(--motion-base)' },
  { change: 'layer enter', selector: '.agent-panel', needle: 'animation: motion-panel var(--motion-slow)' },
  { change: 'settings row fade', selector: '.motion-live .skills-item', needle: 'opacity var(--motion-base)' },
  { change: 'exit duration', selector: '.toast.leaving', needle: 'transition-duration: var(--motion-fast)' },
  { change: 'exit curve', selector: '.toast.leaving', needle: 'transition-timing-function: var(--motion-ease-in)' },
  { change: 'status loop', selector: '.status-dot.running', needle: 'animation: motion-pulse var(--motion-pulse)' }
]

test('every kind of change uses the token the contract names for it', () => {
  const css = readStyles()
  for (const rule of CHANGE_TO_TOKEN) {
    const blocks = declarationsFor(css, rule.selector)
    assert.ok(blocks.length > 0, `${rule.change}: no rule for ${rule.selector} - the map is stale`)
    assert.ok(
      blocks.some((block) => block.replace(/\s+/g, ' ').includes(rule.needle)),
      `${rule.change}: ${rule.selector} does not use ${rule.needle}`
    )
  }
})

/**
 * A surface that replaces the native page has no entrance animation.
 *
 * Settings and the command palette hide the native page in the same event that inserts their
 * surface. A CSS animation is pending on the insertion frame and paints the base style (opacity 1)
 * before its `from` keyframe starts, so the surface flashes fully opaque, drops to 0, then fades in.
 * The user sees a blank frame where the page used to be. These surfaces must paint at full opacity
 * immediately; the exit animation is a separate state and stays.
 */
test('surfaces that replace the native page do not animate in', () => {
  const css = readStyles()
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
  const surfaces = ['.overlay', '.palette-scrim', '.settings-dialog', '.palette']
  const offenses: string[] = []
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = block[2] ?? ''
    for (const part of (block[1] ?? '').split(',')) {
      const subject = part.trim().split(/\s+/).pop() ?? ''
      if (!surfaces.some((surface) => subject.includes(surface))) continue
      for (const animation of declarations.matchAll(/\banimation\s*:\s*([^;]+)/g)) {
        if ((animation[1] ?? '').trim() !== 'none') offenses.push(`${part.trim()}: ${animation[0]}`)
      }
    }
  }
  assert.deepEqual(offenses, [], 'a page-replacing surface would flash its base opacity before the entrance starts')

  for (const surface of surfaces) {
    assert.ok(
      declarationsFor(css, `${surface}:not(.leaving)`).some((block) => /animation:\s*none\b/.test(block)),
      `${surface} needs an explicit no-entrance rule; the generic dialog animation must not reach it`
    )
  }
  assert.ok(
    declarationsFor(css, '.overlay.leaving').some((block) => block.includes('animation-duration: var(--motion-instant)')),
    'the settings exit is an 80ms fade and must survive the entrance removal'
  )
  assert.ok(
    declarationsFor(css, '.dialog.leaving').some((block) => block.includes('animation-duration: var(--motion-instant)')),
    'the settings card shares the overlay exit duration'
  )
})

/**
 * Every list that opens with content is gated by its first paint.
 *
 * The sidebar's gate was not enough: a settings page opens with its permissions/extensions/profiles
 * rows already present, and an animation rule that starts matching when an ancestor appears would
 * replay "all of these just arrived" on every open. These selectors use the same transition +
 * `@starting-style` pair, so only rows inserted after the first frame move.
 */
test('settings lists arrive only after the dialog has painted', () => {
  const css = readStyles()
  const settings = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'src', 'settings.tsx'), 'utf8')
  assert.match(settings, /useMotionLive\(\)/, 'the settings dialog must ask for the gate')
  assert.match(settings, /motion-live/, 'the gate must reach the dialog element')

  const gated = [
    '.skills-item',
    '.skills-market-row',
    '.extensions-item',
    '.permissions-item',
    '.adblock-item',
    '.profiles-row'
  ]
  const startingStyle = /@starting-style\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
  for (const selector of gated) {
    assert.ok(startingStyle.includes(`.motion-live ${selector}`), `${selector} has no starting-style entry`)
    const unconditional = declarationsFor(css, selector).filter((block) => block.includes('animation:'))
    assert.deepEqual(unconditional, [], `${selector} still animates on every mount`)
    assert.ok(
      declarationsFor(css, `.motion-live ${selector}`).some((block) => block.includes('opacity var(--motion-base)')),
      `${selector} is not transition-gated`
    )
  }
})

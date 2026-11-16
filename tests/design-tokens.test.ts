/**
 * The alignment rules written as a check instead of an adjective.
 *
 * Owner's complaint was "the appearance is not aligned" - which cannot be tested, argued
 * about productively, or defended against the next "just tweak it" change. The three
 * rules below are the testable remainder: colours arrive through tokens, type comes from
 * six steps, corners come from five plus registered pills.
 *
 * Two halves, deliberately:
 *
 *   - the *detector* is pinned here, against planted faults. A checker that only ever
 *     passes is worse than no checker: it reports "aligned" while having looked at
 *     nothing.
 *   - the *stylesheet* is measured by `scripts/check-tokens.mjs`, whose exit code is the
 *     gate. The colour count is expressed as a ratchet (see COLOUR_BUDGET): the token
 *     rewrite is in progress, so today's job is to make sure the number cannot go *up*
 *     while it comes down. When the rewrite lands, COLOUR_BUDGET goes to 0 and the
 *     ratchet becomes an absolute rule.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import type { CheckResult, Declaration } from '../scripts/check-tokens.mjs'

/**
 * Colour literals allowed outside custom properties. Zero, now that the token layer
 * carries them: a colour written in a rule cannot be changed in one place, and "the
 * palette drifted" stops being detectable. This started as a ratchet (58 -> 0) while the
 * rewrite was in flight; with the rewrite landed it is an absolute rule.
 */
const COLOUR_BUDGET = 0

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const STYLES = path.join(REPO_ROOT, 'src', 'renderer', 'src', 'styles.css')
const readStyles = (): string => readFileSync(STYLES, 'utf8')

/**
 * The checker lives in `scripts/` as a plain ES module so it can also be run as a CLI.
 * It is loaded by absolute URL rather than by a relative import: the compiled tests run
 * from a temporary directory outside the repository, so `../scripts/...` would resolve
 * to a path that does not exist there.
 */
type Checker = {
  FONT_STEPS: string[]
  RADIUS_STEPS: string[]
  PILL_SELECTORS: string[]
  declarations: (css: string) => Declaration[]
  checkCss: (css: string) => CheckResult
}

let cached: Checker | null = null
const checker = async (): Promise<Checker> => {
  if (!cached) {
    const url = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'check-tokens.mjs')).href
    cached = (await import(url)) as Checker
  }
  return cached
}

const count = async (css: string, rule: string): Promise<number> =>
  (await checker()).checkCss(css).violations.filter((v) => v.rule === rule).length

test('the parser reads the real stylesheet (a check that reads nothing must not pass)', async () => {
  const css = readStyles()
  const decls = (await checker()).declarations(css)
  assert.ok(decls.length > 500, `expected hundreds of declarations, parsed ${decls.length}`)
  const tokens = decls.filter((d) => d.property.startsWith('--'))
  assert.ok(tokens.length > 10, `expected the token block to be parsed too, found ${tokens.length} custom properties`)
})

test('a colour literal outside a token is caught, and one inside a token is not', async () => {
  assert.equal(await count('.x { color: #fff; }', 'colour-literal'), 1, 'a hex in a normal property must be caught')

  const good = ':root { --ink: #ffffff; } .x { color: var(--ink); }'
  assert.equal(await count(good, 'colour-literal'), 0, 'a hex on a custom property is where colours are supposed to live')

  // Every colour syntax we accept today, so a new one cannot slip through by being unlisted.
  for (const literal of ['rgb(1 2 3)', 'hsl(1 2% 3%)', 'oklch(17% .04 253.83)', 'color(display-p3 1 0 0)', '#abcdef80']) {
    assert.equal(await count(`.x { background: ${literal}; }`, 'colour-literal'), 1, `${literal} must be caught`)
  }
  for (const keyword of ['transparent', 'currentColor', 'inherit']) {
    assert.equal(await count(`.x { color: ${keyword}; }`, 'colour-literal'), 0, `${keyword} names a role, not a colour`)
  }
})

test('font-size and radius are held to their steps', async () => {
  const { FONT_STEPS, RADIUS_STEPS } = await checker()
  for (const step of FONT_STEPS) {
    assert.equal(await count(`.x { font-size: ${step}; }`, 'font-step'), 0, `${step} is a step`)
  }
  assert.equal(await count('.x { font-size: 11px; }', 'font-step'), 1, '11px is not a step')
  assert.equal(await count('.x { font-size: 1.2rem; }', 'font-step'), 1, 'a relative size is still outside the scale')

  for (const step of RADIUS_STEPS) {
    assert.equal(await count(`.x { border-radius: ${step}; }`, 'radius-step'), 0, `${step} is a step`)
  }
  assert.equal(await count('.x { border-radius: 5px; }', 'radius-step'), 1, '5px is not a step')
  assert.equal(await count('.x { border-radius: 50%; }', 'radius-step'), 0, 'a circle is a shape, not a step')
})

test('a pill is allowed only where it was registered', async () => {
  const registered = (await checker()).PILL_SELECTORS[0]
  assert.equal(await count(`${registered} { border-radius: 999px; }`, 'radius-step'), 0, 'registered pills pass')
  assert.equal(await count('.something-else { border-radius: 999px; }', 'radius-step'), 1, 'an unregistered pill is a decision nobody made')
})

test('violations name the line the value is on', async () => {
  const css = [':root {', '  --ink: #fff;', '}', '', '.x {', '  color: #000;', '}'].join('\n')
  const [violation] = (await checker()).checkCss(css).violations
  assert.equal(violation.property, 'color')
  assert.equal(violation.line, 6, `expected line 6, got ${violation.line}`)
})

test('a planted fault in the real stylesheet is caught, and only it', async () => {
  const real = readStyles()
  const baseline = await count(real, 'colour-literal')
  const planted = `${real}\n.__planted { color: #123456; }\n`
  assert.equal(await count(planted, 'colour-literal'), baseline + 1, 'the real file plus one hex must yield exactly one more')
})

test('the stylesheet has no more colour literals than the budget', async () => {
  const literals = await count(readStyles(), 'colour-literal')
  assert.ok(
    literals <= COLOUR_BUDGET,
    `${literals} colour literals outside custom properties, budget is ${COLOUR_BUDGET}. ` +
      'Move the colour onto a --token and use var(); the budget only goes down.',
  )
})

test('the stylesheet stays on the type and corner scales', async () => {
  const css = readStyles()
  assert.equal(await count(css, 'font-step'), 0, 'every font-size must be one of the six steps')
  assert.equal(await count(css, 'radius-step'), 0, 'every border-radius must be a step, a circle, or a registered pill')
})



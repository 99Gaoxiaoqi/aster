/**
 * The opening beat on the new-tab page.
 *
 * Three things are worth pinning, and only the third is visible to a person:
 *
 *   1. it is decorative - `aria-hidden`, pointer-transparent, and behind the content, so it cannot become
 *      something to read out or click on;
 *   2. it runs once and stops - a one-shot animation with a fill mode, not a loop, and short enough that the
 *      page is usable before a person has finished reading the first row;
 *   3. under `prefers-reduced-motion` it is not drawn at all. The global floor collapses every animation to
 *      1ms, which for a decorative flourish means one frame of flicker - worse than not drawing it.
 *
 * The colour rule is not restated here: `design-tokens.test.ts` already owns "no colour literals in
 * styles.css", and a second copy of that rule would drift from the first one.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (relative: string): string => readFileSync(path.join(REPO_ROOT, relative), 'utf8')

const PAGE = 'src/renderer/src/newtab-page.tsx'
const STYLES = 'src/renderer/src/styles.css'

/** Every rule block for one selector, so the assertions below cannot accidentally match a neighbour. */
const blocksFor = (css: string, selector: string): string[] => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const out: string[] = []
  const pattern = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'g')
  for (const match of css.matchAll(pattern)) out.push(match[1] ?? '')
  return out
}

test('the opening layer is decorative: hidden from assistive tech and from the pointer', () => {
  const page = read(PAGE)
  assert.match(page, /className="newtab-intro"\s+aria-hidden="true"/, 'the intro must be aria-hidden')
  const css = read(STYLES)
  const [intro] = blocksFor(css, '.newtab-intro')
  assert.ok(intro !== undefined, '.newtab-intro must have a rule')
  assert.match(css, /\.newtab-intro \{[^}]*pointer-events: none/, 'the rings must not take clicks')
  // Two strokes and nothing else: a filled shape would sit behind the text.
  assert.equal(blocksFor(css, '.newtab-intro-ring').length, 1, 'one rule for the ring shape')
  assert.match(page, /<span className="newtab-intro-ring" \/>\s*<span className="newtab-intro-ring" \/>/, 'two rings')
})

test('the beat runs once, ends clean, and is short', () => {
  const css = read(STYLES)
  const [ring] = blocksFor(css, '.newtab-intro-ring')
  assert.ok(ring !== undefined, '.newtab-intro-ring must have a rule')

  // The duration must come from the motion vocabulary, not from a number written in the rule: `motion.test.ts`
  // fails any inline duration, and its reason is right - one token moves every surface at once.
  const duration = /animation:\s*newtab-intro-ring\s+var\((--motion-[a-z-]+)\)/.exec(ring)
  assert.ok(duration !== null, `the ring must take its duration from a --motion-* token; got: ${ring.trim()}`)
  const token = duration[1]
  const declared = new RegExp(`${token}:\\s*(\\d+)ms`).exec(read(STYLES))
  assert.ok(declared !== null, `${token} must be declared in milliseconds`)
  const ms = Number(declared[1])
  assert.ok(ms <= 600, `the opening beat must stay under 600ms; ${token} is ${ms}ms`)
  assert.ok(ms > 0, 'zero would make the ring invisible')

  assert.doesNotMatch(ring, /infinite/, 'a looping opening is not an opening')
  assert.match(ring, /\bboth\b/, 'fill both: otherwise the ring snaps back to its first frame when it ends')
  assert.match(css, /@keyframes newtab-intro-ring/, 'the keyframes must exist')
  // The end state is invisible, so the page is still once the beat is over.
  const keyframes = /@keyframes newtab-intro-ring\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
  assert.ok(keyframes !== '', 'the keyframes block must be readable')
  assert.match(keyframes, /100%\s*\{[^}]*opacity:\s*0/, 'the ring must end at opacity 0')
})

test('under reduced motion the rings are not drawn at all', () => {
  const css = read(STYLES)
  const blocks = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)]
  assert.equal(blocks.length, 1, 'one reduce block: the motion gate reads the first one it finds')

  const body = blocks[0]?.[1] ?? ''
  assert.match(body, /animation-duration:\s*var\(--motion-off\)\s*!important/, 'the 1ms floor must stay')
  assert.match(body, /\.newtab-intro-ring\s*\{\s*display:\s*none/, 'the rings must be hidden, not collapsed to 1ms')
})

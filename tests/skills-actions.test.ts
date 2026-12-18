/**
 * @kind detection
 *
 * The skills page's pointer feedback and the size of its main action.
 *
 * Two things were wrong on one page and both were visible only by comparing it with the rest of the
 * app: rows changed colour under the pointer while the buttons beside them did not ("this one is
 * dead"), and the page's most important buttons were 26px tall next to the 34px buttons settings
 * uses ("this one is minor"). Neither is a bug a type can catch, so the reading is taken from the two
 * files themselves.
 *
 * What this cannot see: whether a real pointer over a real window shows the change. A synthetic mouse
 * event does not produce `:hover`, and reading "there is a :hover rule" is not the same claim as "the
 * person sees a response" - that one needs the window, and it is recorded as unverified rather than
 * turned into a green line here.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const source = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8')

const css = (): string => source('src/renderer/src/styles.css')

/** The declaration block of one selector, matched as one whole comma-separated part so `.skills-tab`
 *  cannot borrow `.skills-tabs` and a shared rule (`.ghost, .primary, .field-control {`) is still found. */
const block = (text: string, selector: string): string => {
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const [, selectors, body] of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectors.split(',').some((part) => part.trim().replace(/\s+/g, ' ') === selector)) return body
  }
  assert.fail(`no rule for ${selector}`)
  return ''
}

test('the three skills controls answer the pointer the way the rows above them do', () => {
  const text = css()
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, '')
  const row = block(text, '.skills-item:hover')
  assert.match(row, /var\(--wash\)/, 'the row hover changed its colour token, so the buttons below are stale')

  // Same token, not merely "some rule exists": one page with two hover colours drifts apart quietly.
  // The button rule excludes `.primary`, and that exclusion is the difference between "the main action
  // answers the pointer" and "the main action stops being the main action while you point at it" - the
  // three-class selector outranks `.primary`'s single class, which repainted the filled button grey.
  for (const selector of ['.skills-button:not(.primary):hover:not(:disabled)', '.skills-action:hover:not(:disabled)']) {
    assert.match(block(text, selector), /var\(--wash\)/, `${selector} does not use the row's hover token`)
  }
  assert.match(block(text, '.primary:hover:not(:disabled)'), /filter: brightness/, 'the filled button lost its own pointer feedback')
  // No rule may repaint a primary button's background on hover: it has one fill, and hover brightens it.
  // Comments carry the word `primary` too, and a comment is not a selector: strip them before scanning,
  // or this check reports prose as a rule (which is how it failed the first time it ran).
  const repaints = [...bare.matchAll(/([^{}]*:hover[^{}]*)\{([^}]*)\}/g)].filter(([, selector, body]) => {
    const reachesPrimary = selector.split(',').some((part) => /primary/.test(part) && !/:not\(\s*\.primary\s*\)/.test(part))
    return reachesPrimary && /background:/.test(body)
  })
  assert.deepEqual(repaints.map(([, selector]) => selector.trim().split(String.fromCharCode(10)).pop()?.trim()), [], 'a hover rule repaints a primary button background')
  // The active tab must not look like a second selection while hovered.
  const tab = block(text, '.skills-tab:not(.active):hover')
  assert.match(tab, /var\(--wash\)/)
  assert.match(tab, /var\(--ink\)/)
})

test('the page\u2019s main action is the same size as a main action elsewhere', () => {
  const text = css()
  const primary = block(text, '.primary')
  assert.match(primary, /height: 34px/, 'the app-wide primary height moved, so the reading below is stale')
  const page = source('src/renderer/src/skills-page.tsx')
  // Create (twice: the button that opens the form and the one that saves it) and save.
  assert.equal(page.match(/className="skills-button primary"/g)?.length, 3, 'the main actions are not marked primary')
  // Everything else stays a secondary control; a page with three primaries has no primary.
  assert.equal(page.match(/className="skills-button"/g)?.length, 3, 'a secondary button was promoted to primary')
})

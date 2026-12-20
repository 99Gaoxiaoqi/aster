/**
 * @kind behavior
 *
 * A reference belongs to the page it was handed out on. After a navigation the page is a different
 * document with a different element table, so `r0` from before names nothing - and "names nothing" must
 * be a refusal, not a best guess at whatever now sits at index 0. Acting on the new element would be a
 * click the model never intended, which is the one failure this whole mechanism exists to prevent.
 *
 * The page side refuses twice, on purpose: `risk` asks before anything is touched, and `act` asks again
 * immediately before dispatch. Both are exercised here, and the count is the reading - with one of the
 * two gates removed the refusal count drops, because the other gate keeps the user-visible answer right
 * while the dispatch path itself has stopped checking.
 *
 * Injection (scripts/inject-check.mjs --only C3): make the generation test in actScript() always pass
 * => a stale `r0` clicks whatever the new page put at index 0.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { actScript, observeScript, riskScript } from '../src/main/interaction/observe-script'

interface Rect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** The stand-in `Element` the page scripts test their table entries against. */
class FakeElementBase {}

class FakeElement extends FakeElementBase {
  readonly tagName: string
  readonly id = ''
  readonly type = 'text'
  readonly disabled = false
  readonly checked = false
  readonly isConnected = true
  readonly textContent: string
  clicks = 0

  private readonly attributes = new Map<string, string>()

  constructor(name: string, tag: string) {
    super()
    this.textContent = name
    this.tagName = tag.toUpperCase()
  }

  get innerText(): string {
    return this.textContent
  }

  getBoundingClientRect(): Rect {
    return { left: 10, top: 10, width: 80, height: 32 }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  closest(): null {
    return null
  }

  click(): void {
    this.clicks += 1
  }

  focus(): void {}

  scrollIntoView(): void {}

  dispatchEvent(): boolean {
    return true
  }
}

interface Page {
  readonly document: unknown
  readonly getComputedStyle: () => { display: string; visibility: string; opacity: string }
  readonly location: { readonly href: string }
  readonly CSS: { escape(value: string): string }
}

const fakePage = (element: FakeElement): Page => ({
  document: {
    title: 'fixture',
    querySelectorAll(selector: string): FakeElement[] {
      if (selector.startsWith('a[href]')) return [element]
      if (selector === 'iframe') return []
      if (selector === '*') return [element]
      throw new Error(`the stand-in was asked for ${selector}, which it does not model`)
    },
    querySelector(): null {
      return null
    },
    getElementById(): null {
      return null
    },
    elementFromPoint(): FakeElement {
      return element
    }
  },
  getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  location: { href: 'https://example.test/' },
  CSS: { escape: (value) => value }
})

type ScriptGlobals = Record<string, unknown>

const compile = (source: string) =>
  new Function(
    'document',
    'getComputedStyle',
    'location',
    'CSS',
    'globalThis',
    'Element',
    'Event',
    'KeyboardEvent',
    'window',
    `return (${source})`
  ) as (...args: unknown[]) => ScriptGlobals

/** Run one page script in a fresh isolated world, as the renderer would. */
const runScript = (source: string, page: Page, sandbox: ScriptGlobals): ScriptGlobals => {
  const fn = compile(source)
  const event = class {
    constructor(_type: string) {}
  }
  return fn(page.document, page.getComputedStyle, page.location, page.CSS, sandbox, FakeElementBase, event, event, { scrollY: 0, scrollBy() {}, innerWidth: 1280, innerHeight: 720 })
}

const observe = (page: Page, sandbox: ScriptGlobals, generation: number): ScriptGlobals =>
  runScript(observeScript({ generation, format: 'dom', limit: 40, start: 0 }), page, sandbox)

test('C3: a reference from before a navigation is refused by both gates, and nothing is clicked', (t) => {
  // The page the model observed: one clickable control, generation 1.
  const before = new FakeElement('Search', 'button')
  const beforeSandbox: ScriptGlobals = {}
  const first = observe(fakePage(before), beforeSandbox, 1)
  assert.equal((first.nodes as Array<{ ref: string }>)[0]?.ref, 'r0', 'the fixture must hand out r0 for this to be about a stale ref')

  // Navigation: a new document, a new isolated world, and a different control at index 0.
  const after = new FakeElement('Delete account', 'button')
  const afterSandbox: ScriptGlobals = {}
  observe(fakePage(after), afterSandbox, 2)

  // The model still holds generation 1 / r0 from the old page.
  const risk = runScript(riskScript({ generation: 1, ref: 'r0', action: 'click' }), fakePage(after), afterSandbox)
  const act = runScript(
    actScript({ generation: 1, ref: 'r0', action: 'click' }),
    fakePage(after),
    afterSandbox
  )

  const refusals = [risk, act].filter((answer) => answer.ok === false && answer.problem === 'generation').length
  t.diagnostic(`C3-stale: refusals=${refusals} click-through=${after.clicks}`)

  assert.equal(risk.problem, 'generation', 'the pre-action gate must say the page changed, not guess a new target')
  assert.equal(act.ok, false, 'the dispatch gate must refuse even if the pre-action gate were skipped')
  assert.equal(act.problem, 'generation', 'the refusal must name the generation, so the next step is "observe again"')
  assert.equal(after.clicks, 0, 'nothing on the new page may be clicked on behalf of a reference from the old one')
})

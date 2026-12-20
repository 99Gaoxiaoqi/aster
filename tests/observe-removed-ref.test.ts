/**
 * @kind behavior
 *
 * A reference names a control, not a position. When the control leaves the document, the reference dies
 * with it: the answer is "it is not on the page any more", and nothing is clicked on its behalf. The
 * alternative - quietly retargeting whatever now occupies its place - turns a stale reference into a
 * mis-click, which is the failure this mechanism exists to prevent.
 *
 * Three page-side entries answer that question today (`risk` before touching, `act` before dispatching,
 * `expect` while polling), and each refuses on its own. That is what makes this check able to fail: with
 * the dispatch-side gate removed the other two still refuse, so the user-visible answer stays right while
 * a detached node gets clicked - and the count is what moves.
 *
 * Injection (scripts/inject-check.mjs --only C4): drop `|| !element.isConnected` from actScript()
 * => a reference to a removed control is dispatched instead of refused (refusals 3 -> 2, clicks 0 -> 1).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { actScript, expectScript, observeScript, riskScript } from '../src/main/interaction/observe-script'

interface Rect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** The stand-in `Element` the page scripts test their table entries against. */
class FakeElementBase {}

class FakeElement extends FakeElementBase {
  readonly tagName = 'BUTTON'
  readonly id = ''
  readonly type = 'button'
  readonly disabled = false
  readonly checked = false
  readonly textContent = 'Save'
  isConnected = true
  clicks = 0

  get innerText(): string {
    return this.textContent
  }

  getBoundingClientRect(): Rect {
    return { left: 10, top: 10, width: 80, height: 32 }
  }

  getAttribute(): null {
    return null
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

/** The page as the two calls see it: the element is in the document or it is not. */
const fakePage = (element: FakeElement): Page => ({
  document: {
    title: 'fixture',
    querySelectorAll(selector: string): FakeElement[] {
      if (selector.startsWith('a[href]')) return element.isConnected ? [element] : []
      if (selector === 'iframe') return []
      if (selector === '*') return element.isConnected ? [element] : []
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

const runScript = (source: string, page: Page, sandbox: ScriptGlobals): ScriptGlobals => {
  const event = class {
    constructor(_type: string) {}
  }
  const fn = new Function(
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
  return fn(
    page.document,
    page.getComputedStyle,
    page.location,
    page.CSS,
    sandbox,
    FakeElementBase,
    event,
    event,
    { scrollY: 0, scrollBy() {}, innerWidth: 1280, innerHeight: 720 }
  )
}

test('C4: a control that left the page is refused by all three entries, and nothing is clicked', (t) => {
  const element = new FakeElement()
  const page = fakePage(element)
  const sandbox: ScriptGlobals = {}
  const observed = runScript(observeScript({ generation: 1, format: 'dom', limit: 40, start: 0 }), page, sandbox)
  assert.equal((observed.nodes as Array<{ ref: string }>)[0]?.ref, 'r0', 'the fixture must hand out r0 for this to be about a stale ref')

  // The control leaves the document; the reference in the table still names it.
  element.isConnected = false

  const risk = runScript(riskScript({ generation: 1, ref: 'r0', action: 'click' }), page, sandbox)
  const act = runScript(actScript({ generation: 1, ref: 'r0', action: 'click' }), page, sandbox)
  const expect = runScript(expectScript({ generation: 1, ref: 'r0', text: 'Save' }), page, sandbox)

  const refusals = [risk.problem === 'removed', act.problem === 'removed', expect.removed === true].filter(Boolean).length
  t.diagnostic(`C4-removed: refusals=${refusals} clicks=${element.clicks}`)

  assert.equal(risk.problem, 'removed', 'the pre-action gate must say the control left the page')
  assert.equal(act.ok, false, 'the dispatch gate must refuse a detached control even if the pre-action gate were skipped')
  assert.equal(act.problem, 'removed', 'the refusal must name what happened, so the next step is "observe again"')
  assert.equal(expect.removed, true, 'a poll on a removed control reports removal, not "the condition is false"')
  assert.equal(element.clicks, 0, 'a reference to a removed control must not click it')
})

/**
 * @kind behavior
 *
 * C11: a control that would submit the form is refused unless the person approved that sentence, and the
 * refusal happens before anything is dispatched.
 *
 * The order is the whole point. `element.click()` on a submit button submits the form synchronously, so a
 * check made afterwards would be a report on damage already done. This test starts at the host's own
 * message channel, uses the **real** `Interaction.probe` against a fake page (the same execution harness
 * `interaction-password` uses), sends no token at all, and asserts both halves: the answer says approval is
 * needed, and the element was never clicked.
 *
 * Injection (scripts/inject-check.mjs --only C11): `needsApproval: false` in `Interaction.probe`'s answer.
 * Emptying the host's gate with `if (false)` does not compile - that block is what narrows `action` to
 * click/press, and TypeScript keeps declared types in unreachable code - so the edit lands on the line that
 * makes the gate fire at all.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { AgentHost } from '../src/main/agent-host'
import type { AgentBrowser } from '../src/main/browser-router'
import { Interaction } from '../src/main/interaction/session'
import type { SettingsStore } from '../src/main/settings-store'

interface Rect {
  readonly width: number
  readonly height: number
}

class FakeElementBase {}

class FakeElement extends FakeElementBase {
  readonly tagName: string
  readonly id = ''
  readonly className = ''
  readonly type: string
  readonly disabled = false
  readonly checked = false
  readonly isConnected = true
  readonly shadowRoot = null
  readonly textContent: string
  clicks = 0

  private readonly attributes = new Map<string, string>()

  constructor(name: string, tag: string, type = '') {
    super()
    this.textContent = name
    this.tagName = tag.toUpperCase()
    this.type = type
  }

  get innerText(): string {
    return this.textContent
  }

  get value(): string {
    return ''
  }

  getBoundingClientRect(): Rect {
    return { width: 80, height: 32 }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  /** A submit button inside a form: the one shape the pre-dispatch gate exists for. */
  closest(selector: string): { tagName: string } | null {
    return selector === 'form' ? { tagName: 'FORM' } : null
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
  readonly document: {
    readonly title: string
    querySelectorAll(selector: string): FakeElement[]
    querySelector(selector: string): null
    getElementById(id: string): null
  }
  readonly getComputedStyle: () => { display: string; visibility: string; opacity: string }
  readonly location: { readonly href: string }
  readonly CSS: { escape(value: string): string }
}

const fakePage = (elements: readonly FakeElement[]): Page => ({
  document: {
    title: 'fixture',
    querySelectorAll(selector: string): FakeElement[] {
      if (selector === 'iframe') return []
      return [...elements]
    },
    querySelector(): null {
      return null
    },
    getElementById(): null {
      return null
    }
  },
  getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  location: { href: 'https://shop.example/cart' },
  CSS: { escape: (value) => value }
})

type ScriptGlobals = Record<string, unknown>

const execute = (source: string, page: Page, sandbox: ScriptGlobals): ScriptGlobals => {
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
    { scrollY: 0, scrollBy() {} }
  )
}

const contentsFor = (page: Page, sandbox: ScriptGlobals) => ({
  getURL: () => page.location.href,
  getTitle: () => page.document.title,
  isDestroyed: () => false,
  // `DialogLog.watch` attaches here; a probe on a page with a native dialog is a different card's test.
  debugger: {
    isAttached: () => false,
    attach: () => undefined,
    detach: () => undefined,
    sendCommand: async () => ({}),
    on: () => undefined,
    removeListener: () => undefined
  },
  executeJavaScriptInIsolatedWorld: async (_world: number, scripts: Array<{ code: string }>): Promise<unknown> => {
    const code = scripts[0]?.code ?? ''
    // The settle window needs MutationObserver and document.documentElement, which this stand-in does not
    // model; the action and probe scripts are executed against the same page.
    if (code.includes('new MutationObserver')) return { ok: true }
    if (code.includes('globalThis.__asterMutationCounter') && code.includes('state.read()')) {
      return { count: 0, scrolled: false }
    }
    if (code.includes('globalThis.__asterMutationCounter') && code.includes('state.stop()')) {
      return { ok: true }
    }
    return execute(code, page, sandbox)
  }
})

type Outcome = { ok: boolean; error?: string; result?: Record<string, unknown> }

const receive = (host: AgentHost, message: unknown): void => {
  ;(host as unknown as { receive(value: unknown): void }).receive(message)
}

const makeHost = (outcomes: Outcome[], contents: unknown): AgentHost => {
  const tab = { id: 4, title: 'Cart', url: 'https://shop.example/cart', owner: 'chat:test' }
  const browser = {
    currentProfileId: () => 'test-profile',
    activeTab: () => tab,
    listTabs: () => [tab],
    privateTab: () => false,
    accessibleToAgent: () => true,
    accessibleToCaller: () => true,
    ownsTab: (caller: string) => caller === 'chat:test',
    // The same contents object for every call: the page's `state` lives in its sandbox, and a fresh one
    // per call loses the generation the references were handed out in (measured: "this reference is from
    // a previous page").
    webContentsOf: () => contents
  } as unknown as AgentBrowser
  const child = {
    postMessage(message: { type?: string; outcome?: Outcome }): void {
      if (message.type === 'browserResult' && message.outcome !== undefined) outcomes.push(message.outcome)
    }
  }
  const host = new AgentHost(browser, {} as SettingsStore, () => undefined, null, new Interaction())
  ;(host as unknown as { child: unknown }).child = child
  return host
}

test('C11: a submit control with no token is refused, and the element is never clicked', async (t) => {
  const pay = new FakeElement('Pay now', 'button', 'submit')
  const plain = new FakeElement('Help', 'button', 'button')
  const page = fakePage([pay, plain])
  const contents = contentsFor(page, {})
  const outcomes: Outcome[] = []
  const host = makeHost(outcomes, contents)

  receive(host, { type: 'browser', id: 1, method: 'observe', params: { tabId: 4 }, owner: 'chat:test' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const refs = outcomes[0]?.result?.['nodes'] as Array<{ ref?: string; name?: string }> | undefined
  assert.ok(Array.isArray(refs) && refs.length === 2, `observe must hand out two refs, got ${JSON.stringify(outcomes[0])}`)
  const payRef = refs.find((node) => node.name === 'Pay now')?.ref
  assert.ok(typeof payRef === 'string' && payRef.length > 0, 'the submit button has no reference')

  receive(host, {
    type: 'browser',
    id: 2,
    method: 'act',
    // No `approval`: the caller has not been to the person yet.
    params: { tabId: 4, ref: payRef, action: 'click' },
    owner: 'chat:test'
  })
  await new Promise<void>((resolve) => setImmediate(resolve))

  const outcome = outcomes[1]
  const blocked = outcome?.result !== undefined && outcome.result['blocked'] !== undefined ? 1 : 0
  // Printed before the assertions so a red run still carries the row inject-check reads.
  t.diagnostic(`C11-submit: answers=${outcomes.length} blocked=${blocked} clicks=${pay.clicks}`)

  assert.equal(outcomes.length, 2, 'the act call produced no answer at all')
  assert.equal(pay.clicks, 0, 'a submit button was clicked without an approval token')
  assert.equal(blocked, 1, 'the answer does not say the call was blocked pending approval')
  assert.equal(outcome?.result?.['needsApproval'], true)
  assert.equal(outcome?.result?.['reason'], 'form-submit')
})

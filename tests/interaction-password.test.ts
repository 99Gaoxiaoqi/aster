/**
 * C15 and C18: the two sides of writing into a control.
 *
 * C15 is the negative control: a password field is refused, and the value is not written. C18 is the
 * read-back rule: when the page rewrites what was sent, `controlState` is `unverified` and `actual`
 * carries what the page really holds.
 *
 * Both run through `Interaction.act` rather than calling `actScript` directly. The effect being checked
 * lives on the page (the element's value), so the test reads that element after the call; it never trusts
 * a value copied into the answer.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { Interaction, type ActAnswer } from '../src/main/interaction/session'

interface Rect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

class FakeElementBase {}

class FakeElement extends FakeElementBase {
  readonly tagName: string
  readonly id = ''
  readonly type: string
  readonly disabled = false
  readonly checked = false
  readonly isConnected = true
  readonly textContent: string
  clicks = 0

  private readonly attributes = new Map<string, string>()
  private ownValue = ''
  private readonly format: ((value: string) => string) | undefined

  constructor(name: string, tag: string, type: string, format?: (value: string) => string) {
    super()
    this.textContent = name
    this.tagName = tag.toUpperCase()
    this.type = type
    this.format = format
  }

  get innerText(): string {
    return this.textContent
  }

  get value(): string {
    return this.ownValue
  }

  set value(next: string) {
    this.ownValue = this.format === undefined ? String(next) : this.format(String(next))
  }

  // What a real text control does with a selection and an insertion; the fake debugger below calls these
  // so `Input.insertText` lands where the page script put the caret instead of overwriting blindly.
  private selectionStart = 0
  private selectionEnd = 0
  private tracked = false

  select(): void {
    this.tracked = true
    this.selectionStart = 0
    this.selectionEnd = this.value.length
  }

  setSelectionRange(start: number, end: number): void {
    this.tracked = true
    this.selectionStart = start
    this.selectionEnd = end
  }

  insertText(text: string): void {
    const current = this.value
    const start = this.tracked ? this.selectionStart : current.length
    const end = this.tracked ? this.selectionEnd : current.length
    this.value = current.slice(0, start) + text + current.slice(end)
    this.tracked = true
    this.selectionStart = start + text.length
    this.selectionEnd = start + text.length
  }

  backspace(): void {
    const current = this.value
    const start = this.tracked ? this.selectionStart : current.length
    const end = this.tracked ? this.selectionEnd : current.length
    if (start !== end) {
      this.value = current.slice(0, start) + current.slice(end)
      this.selectionStart = start
      this.selectionEnd = start
    } else if (start > 0) {
      this.value = current.slice(0, start - 1) + current.slice(start)
      this.selectionStart = start - 1
      this.selectionEnd = start - 1
    }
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
  readonly document: {
    readonly title: string
    querySelectorAll(selector: string): FakeElement[]
    querySelector(selector: string): null
    getElementById(id: string): null
    elementFromPoint(_x: number, _y: number): FakeElement
  }
  readonly getComputedStyle: () => { display: string; visibility: string; opacity: string }
  readonly location: { readonly href: string }
  readonly CSS: { escape(value: string): string }
}

const fakePage = (element: FakeElement): Page => ({
  document: {
    title: 'fixture',
    querySelectorAll(selector: string): FakeElement[] {
      if (selector === 'iframe') return []
      return [element]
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
    { scrollY: 0, scrollBy() {}, innerWidth: 1280, innerHeight: 720 }
  )
}

const contentsFor = (page: Page, sandbox: ScriptGlobals) => ({
  getURL: () => page.location.href,
  getTitle: () => page.document.title,
  // The debugger the real main process attaches to: Insert.insertText / Backspace land on the element.
  debugger: {
    isAttached: () => false,
    attach: () => undefined,
    detach: () => undefined,
    sendCommand: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method === 'Input.insertText') {
        page.document.elementFromPoint(0, 0).insertText(String(params?.text ?? ''))
        return {}
      }
      if (method === 'Input.dispatchKeyEvent' && params?.key === 'Backspace') {
        page.document.elementFromPoint(0, 0).backspace()
        return {}
      }
      return {}
    },
    on: () => undefined,
    removeListener: () => undefined
  },
  executeJavaScriptInIsolatedWorld: async (_world: number, scripts: Array<{ code: string }>): Promise<unknown> => {
    const code = scripts[0]?.code ?? ''
    // The settle window only needs a counter; running its scripts against this small stand-in would
    // require modelling MutationObserver and document.documentElement as well. The action script itself
    // is still executed against the same page.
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

const noNetwork = () => ({
  available: false,
  reason: 'this test does not model the network',
  cursor: 0,
  entriesAfter: () => []
})

type PageHandle = Parameters<Interaction['act']>[1]

test('C15: a password field is refused, and the value is not written into the page', async (t) => {
  const element = new FakeElement('Password', 'input', 'password')
  const page = fakePage(element)
  const contents = contentsFor(page, {})
  const interaction = new Interaction()

  const observed = await interaction.observe(1, contents as unknown as PageHandle, { format: 'dom', limit: 40 })
  assert.equal(observed.nodes[0]?.ref, 'r0', 'the fixture has to hand out r0')

  let thrown: unknown
  try {
    await interaction.act(
      1,
      contents as unknown as PageHandle,
      { ref: 'r0', action: 'fill', value: 'hunter2' },
      noNetwork
    )
  } catch (error) {
    thrown = error
  }

  // Read the element, not an `actual` field: a returned `''` while the DOM was written is the exact
  // shape this control exists to catch.
  const writes = element.value === '' ? 0 : 1
  t.diagnostic(`C15-password: writes=${writes}`)

  assert.ok(thrown instanceof Error, 'a password fill must be refused, not returned as a successful action')
  assert.match(thrown instanceof Error ? thrown.message : '', /密码框/)
  assert.equal(writes, 0, 'the refused value must not reach the element')
})

test('C18: a page that rewrites the value reports unverified and returns what it actually holds', async (t) => {
  const element = new FakeElement('Code', 'input', 'text', (value) => value.toUpperCase())
  const page = fakePage(element)
  const contents = contentsFor(page, {})
  const interaction = new Interaction()

  const observed = await interaction.observe(1, contents as unknown as PageHandle, { format: 'dom', limit: 40 })
  assert.equal(observed.nodes[0]?.ref, 'r0', 'the fixture has to hand out r0')

  const answer: ActAnswer = await interaction.act(
    1,
    contents as unknown as PageHandle,
    { ref: 'r0', action: 'fill', value: 'abc' },
    noNetwork
  )
  const unverified = answer.controlState === 'unverified' ? 1 : 0
  t.diagnostic(`C18-control-state: unverified=${unverified}`)

  assert.equal(answer.actual, 'ABC', 'the answer has to report what the page actually holds')
  assert.equal(answer.controlState, 'unverified', 'a rewritten value must not be reported as verified')
})

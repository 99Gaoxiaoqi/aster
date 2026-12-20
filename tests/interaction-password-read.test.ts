/**
 * C27: a password field's text is not readable, in any of the three places it used to leave.
 *
 * C15 refuses to write into a password field; that says nothing about reading one. Three answers used to
 * carry the value: the node list from `observe`, the `actual` field of a failed `expect`, and the
 * `actual` field of a password fill's read-back. The rule is that the key is **absent**, not masked: a
 * masked string still tells whoever finds it "this field's value is ***", and a model that finds it will
 * type it back into the page.
 *
 * All three run through `Interaction.observe` / `Interaction.expect` / `Interaction.act` and read the element
 * itself for the positive control. C27-c became behavioural with C16: until a password could be filled, its
 * read-back sat behind C15's refusal and no test could reach it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { Interaction } from '../src/main/interaction/session'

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

  constructor(name: string, tag: string, type: string, value = '') {
    super()
    this.textContent = name
    this.tagName = tag.toUpperCase()
    this.type = type
    this.ownValue = value
  }

  get innerText(): string {
    return this.textContent
  }

  get value(): string {
    return this.ownValue
  }

  set value(next: string) {
    this.ownValue = String(next)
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
      if (selector === '*') return []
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

type PageHandle = Parameters<Interaction['observe']>[1]

test('C27-a: a password field appears in the list without its value, and a text field keeps its own', async (t) => {
  const secret = new FakeElement('Password', 'input', 'password', 'hunter2-exact')
  const secretPage = fakePage(secret)
  const secretAnswer = await new Interaction().observe(
    1,
    contentsFor(secretPage, {}) as unknown as PageHandle,
    { format: 'dom', limit: 40 }
  )
  const node = secretAnswer.nodes[0]
  assert.ok(node !== undefined, 'the fixture has to hand out one node')
  const keyPresent = Object.prototype.hasOwnProperty.call(node, 'value') ? 1 : 0
  const textLeak = secretAnswer.lines.join('\n').includes('hunter2-exact') ? 1 : 0
  const leaked = keyPresent + textLeak

  // Positive control: the same rule must not remove `value` from every control, or a page's text inputs
  // would stop describing themselves and nobody would notice a regression that looks like a fix.
  const plain = new FakeElement('Search', 'input', 'text', 'plain words')
  const plainAnswer = await new Interaction().observe(
    2,
    contentsFor(fakePage(plain), {}) as unknown as PageHandle,
    { format: 'dom', limit: 40 }
  )
  const plainKept = plainAnswer.nodes[0]?.value === 'plain words' ? 1 : 0

  t.diagnostic(`C27a-read: leakedValues=${leaked}`)
  assert.equal(leaked, 0, 'a password field must not carry its value in any form, including the text lines')
  assert.equal(plainKept, 1, 'a text input must still report the value it holds')
})

test('C27-b: expect may compare a password but never echoes it', async (t) => {
  const secret = new FakeElement('Password', 'input', 'password', 'hunter2-exact')
  const contents = contentsFor(fakePage(secret), {}) as unknown as PageHandle
  // One instance for both calls: the generation book lives per Interaction, and an expectation asked of a
  // different one is stale rather than false - which would make this test pass for the wrong reason.
  const interaction = new Interaction()
  const observed = await interaction.observe(3, contents, { format: 'dom', limit: 40 })
  assert.equal(observed.nodes[0]?.ref, 'r0', 'the fixture has to hand out r0')

  const mismatch = await interaction.expect(3, contents, { ref: 'r0', value: 'wrong', timeoutMs: 0 })
  const match = await interaction.expect(3, contents, { ref: 'r0', value: 'hunter2-exact', timeoutMs: 0 })

  // The element really holds the secret - otherwise "no echo" would be true because nothing was there.
  assert.equal(secret.value, 'hunter2-exact')
  const echoed = [mismatch, match].filter((answer) => answer.actual !== undefined).length

  // Positive control: a text field's mismatch still says what the page holds, or the fix would have
  // removed the diagnosis everyone relies on.
  const plain = new FakeElement('Search', 'input', 'text', 'other words')
  const plainContents = contentsFor(fakePage(plain), {}) as unknown as PageHandle
  const plainInteraction = new Interaction()
  await plainInteraction.observe(4, plainContents, { format: 'dom', limit: 40 })
  const plainAnswer = await plainInteraction.expect(4, plainContents, { ref: 'r0', value: 'wanted', timeoutMs: 0 })
  const plainKept = plainAnswer.actual === 'other words' ? 1 : 0

  t.diagnostic(`C27b-read: echoedValues=${echoed}`)
  assert.equal(mismatch.met, false, 'the fixture has to disagree with `wrong` for this to be a mismatch')
  assert.equal(match.met, true, 'the fixture has to agree with the stored value for this to be a match')
  assert.equal(echoed, 0, 'neither a match nor a mismatch may return the password field`s value')
  assert.equal(plainKept, 1, 'a text input must still report what it holds when an expectation fails')
})

test('C27-c: a successful password fill still answers without the value', async (t) => {
  // Behavioural since C16: before that this branch could not be reached, so the check read the source
  // instead. Now a password fill can succeed, and the read-back is the thing that has to stay quiet.
  const secret = new FakeElement('Password', 'input', 'password', '')
  const contents = contentsFor(fakePage(secret), {}) as unknown as PageHandle
  const interaction = new Interaction()
  const observed = await interaction.observe(5, contents, { format: 'dom', limit: 40 })
  assert.equal(observed.nodes[0]?.ref, 'r0', 'the fixture has to hand out r0')

  const answer = await interaction.act(
    5,
    contents,
    { ref: 'r0', action: 'fill', value: 'hunter2-exact' },
    noNetwork,
    { userMessage: 'the password is hunter2-exact' }
  )

  // The fill really happened - otherwise "no read-back" would be true because nothing was written.
  assert.equal(secret.value, 'hunter2-exact', 'the fixture has to hold the value for this to mean anything')
  const echoed = Object.prototype.hasOwnProperty.call(answer, 'actual') ? 1 : 0

  t.diagnostic(`C27c-read: actEcho=${echoed}`)
  assert.equal(echoed, 0, 'a password fill must not read the value back, even when it succeeded')
})


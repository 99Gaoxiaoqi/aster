/**
 * C16: a password field is filled only with words the user actually sent on this turn.
 *
 * The decision is made in the main process and the page is only told a boolean, so the user's message
 * never travels into the page. Every case here goes through `Interaction.act` with the internal
 * `options.userMessage` a tool argument cannot supply, and reads the element afterwards: the claim is
 * about what the page holds, not about what an answer says.
 *
 * The two directions matter equally. "Always refuse" passes every negative case, and "always allow"
 * passes every positive one; an injection in each direction is what keeps this from being a guard that
 * only fails one way.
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

  constructor(name: string, tag: string, type: string) {
    super()
    this.textContent = name
    this.tagName = tag.toUpperCase()
    this.type = type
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
      if (selector === 'iframe' || selector === '*') return []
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

type PageHandle = Parameters<Interaction['act']>[1]

/** One page holding one control, already observed so `r0` is usable. */
const fixture = async (element: FakeElement) => {
  const contents = contentsFor(fakePage(element), {}) as unknown as PageHandle
  const interaction = new Interaction()
  const observed = await interaction.observe(1, contents, { format: 'dom', limit: 40 })
  assert.equal(observed.nodes[0]?.ref, 'r0', 'the fixture has to hand out r0')
  return { interaction, contents }
}

const fill = (
  interaction: Interaction,
  contents: PageHandle,
  value: string,
  extra: { userMessage?: string } = {}
) => interaction.act(1, contents, { ref: 'r0', action: 'fill', value }, noNetwork, extra)

test('C16: a password is filled when this turn`s message contains the exact value', async (t) => {
  const element = new FakeElement('Password', 'input', 'password')
  const { interaction, contents } = await fixture(element)

  const answer = await fill(interaction, contents, 'Hunter2', { userMessage: 'my password is Hunter2, use that' })
  const wrote = element.value === 'Hunter2' ? 1 : 0
  // No read-back of a password, not even on a successful fill (C27-c, now on a reachable path).
  const echoed = Object.prototype.hasOwnProperty.call(answer, 'actual') ? 1 : 0

  t.diagnostic(`C16-supplied: wrote=${wrote} echoed=${echoed}`)
  assert.equal(wrote, 1, 'a value the user sent in this turn must be written into the password field')
  assert.equal(echoed, 0, 'the answer must not read a password back, even when the fill succeeded')
})

test('C16: a password is refused when the value is not in this turn`s message', async (t) => {
  const element = new FakeElement('Password', 'input', 'password')
  const { interaction, contents } = await fixture(element)

  let refused = 0
  try {
    await fill(interaction, contents, 'Hunter2', { userMessage: 'please log me in to the shop' })
  } catch (error) {
    refused = error instanceof Error && /密码框/.test(error.message) ? 1 : 0
  }

  t.diagnostic(`C16-unsupplied: refused=${refused} wrote=${element.value === '' ? 0 : 1}`)
  assert.equal(refused, 1, 'a password value the user never sent must be refused, not filled')
  assert.equal(element.value, '', 'a refused fill must not reach the element')
})

test('C16: no message, an empty value and a near miss are all refused', async (t) => {
  const cases: Array<{ name: string; value: string; extra: { userMessage?: string } }> = [
    { name: 'no message at all', value: 'Hunter2', extra: {} },
    { name: 'empty value', value: '', extra: { userMessage: 'anything at all' } },
    { name: 'case differs', value: 'Hunter2', extra: { userMessage: 'my password is hunter2' } },
    // Trailing whitespace in the value: a trim would make this match, and trimming is exactly what the
    // rule forbids. A value that only matches after normalisation is not a value the user sent.
    { name: 'trailing space in the value', value: 'Hunter2 ', extra: { userMessage: 'my password is Hunter2' } },
    { name: 'value is a longer string than the message', value: 'Hunter2!', extra: { userMessage: 'Hunter2' } }
  ]
  let refused = 0
  for (const entry of cases) {
    const element = new FakeElement('Password', 'input', 'password')
    const { interaction, contents } = await fixture(element)
    try {
      await fill(interaction, contents, entry.value, entry.extra)
    } catch {
      if (element.value === '') refused += 1
    }
  }

  t.diagnostic(`C16-nearmiss: refused=${refused}`)
  assert.equal(refused, cases.length, 'every near miss must be refused: exact, case-sensitive, no trim')
})

test('C16: a non-password control still writes a value the message does not contain', async (t) => {
  const element = new FakeElement('Search', 'input', 'text')
  const { interaction, contents } = await fixture(element)

  await fill(interaction, contents, 'running shoes', { userMessage: 'find me something warm' })
  const wrote = element.value === 'running shoes' ? 1 : 0

  t.diagnostic(`C16-textcontrol: wrote=${wrote}`)
  assert.equal(wrote, 1, 'the rule narrows password fills only; it must not narrow every fill')
})

test('C16: a tool argument claiming the value came from the user is ignored', async (t) => {
  const element = new FakeElement('Password', 'input', 'password')
  const { interaction, contents } = await fixture(element)

  let refused = 0
  try {
    // The forgery: an extra field on the action that asks the main process to trust it.
    await interaction.act(
      1,
      contents,
      { ref: 'r0', action: 'fill', value: 'Hunter2', allowPassword: true } as unknown as Parameters<
        Interaction['act']
      >[2],
      noNetwork,
      { userMessage: 'nothing relevant here' }
    )
  } catch {
    refused = element.value === '' ? 1 : 0
  }

  t.diagnostic(`C16-forged: refused=${refused}`)
  assert.equal(refused, 1, 'the decision must come from the run`s own message, never from the action')
})

test('C16: the page script never receives the message, only the value it has to type', async (t) => {
  // The one continuous proof that the decision stayed in the main process: if a refactor ever splices the
  // message into the template, every other check here still passes, because they only look at what the page
  // did. This one looks at the string that was sent to the page.
  const element = new FakeElement('Password', 'input', 'password')
  const message = '登录用 Hunter2 就好'
  const scripts: string[] = []
  // One sandbox for observe and act: the reference book lives there, and a fresh object per call would make
  // every act look like it came from a previous page.
  const sandbox: ScriptGlobals = {}
  const contents = {
    getURL: () => 'https://example.test/',
    getTitle: () => 'fixture',
    debugger: {
      isAttached: () => false,
      attach: () => undefined,
      detach: () => undefined,
      sendCommand: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
        if (method === 'Input.insertText') {
          element.insertText(String(params?.text ?? ''))
          return {}
        }
        if (method === 'Input.dispatchKeyEvent' && params?.key === 'Backspace') {
          element.backspace()
          return {}
        }
        return {}
      },
      on: () => undefined,
      removeListener: () => undefined
    },
    executeJavaScriptInIsolatedWorld: async (_world: number, sent: Array<{ code: string }>): Promise<unknown> => {
      const code = sent[0]?.code ?? ''
      scripts.push(code)
      if (code.includes('new MutationObserver')) return { ok: true }
      if (code.includes('globalThis.__asterMutationCounter') && code.includes('state.read()')) {
        return { count: 0, scrolled: false }
      }
      if (code.includes('globalThis.__asterMutationCounter') && code.includes('state.stop()')) return { ok: true }
      return execute(code, fakePage(element), sandbox)
    }
  } as unknown as PageHandle

  const interaction = new Interaction()
  const observed = await interaction.observe(6, contents, { format: 'dom', limit: 40 })
  assert.equal(observed.nodes[0]?.ref, 'r0', 'the fixture has to hand out r0')
  await interaction.act(6, contents, { ref: 'r0', action: 'fill', value: 'Hunter2' }, noNetwork, {
    userMessage: message
  })

  const dispatch = scripts.find((code) => code.includes('mayFillSecret')) ?? ''
  assert.notEqual(dispatch, '', 'the action script has to be among the captured strings')
  // The value itself belongs there - it is what the page types. Nothing else from the message does.
  assert.equal(dispatch.includes('Hunter2'), true, 'the value must reach the page, or nothing can be filled')
  const fragments = ['登录用', '就好', message]
  const leaked = fragments.filter((fragment) => dispatch.includes(fragment)).length

  // Stronger than a list of words to look for: two different messages carrying the same value must produce
  // the same bytes. Anything the message could influence would make these two strings differ, including a
  // detail nobody thought to name in a fragment list.
  await interaction.act(6, contents, { ref: 'r0', action: 'fill', value: 'Hunter2' }, noNetwork, {
    userMessage: '另一个完全不同的句子，也带 Hunter2 与别的词'
  })
  const second = scripts.filter((code) => code.includes('mayFillSecret')).at(-1) ?? ''
  const differs = second === dispatch ? 0 : 1

  t.diagnostic(`C16-script: leakedFragments=${leaked} differs=${differs}`)
  assert.equal(leaked, 0, 'the message must not travel into the page script; only the boolean does')
  assert.equal(differs, 0, 'the script must not depend on the message at all, not even on a word nobody listed')
})

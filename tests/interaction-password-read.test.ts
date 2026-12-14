/**
 * C27: a password field's text is not readable, in any of the three places it used to leave.
 *
 * C15 refuses to write into a password field; that says nothing about reading one. Three answers used to
 * carry the value: the node list from `observe`, the `actual` field of a failed `expect`, and the
 * `actual` field of a password fill's read-back. The rule is that the key is **absent**, not masked: a
 * masked string still tells whoever finds it "this field's value is ***", and a model that finds it will
 * type it back into the page.
 *
 * C27-a and C27-b run through `Interaction.observe` / `Interaction.expect` and read the element itself
 * for the positive control. C27-c is a static scan today because the read-back sits behind C15's refusal:
 * nothing can reach it until C16 lets a password be filled. That is recorded here rather than papered over,
 * because a behavioural test for it would be a test of a branch that cannot execute.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { Interaction } from '../src/main/interaction/session'

interface Rect {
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

  getBoundingClientRect(): Rect {
    return { width: 80, height: 32 }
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
    { scrollY: 0, scrollBy() {} }
  )
}

const contentsFor = (page: Page, sandbox: ScriptGlobals) => ({
  getURL: () => page.location.href,
  getTitle: () => page.document.title,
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

test('C27-c: the password read-back branch returns no value (static until C16 opens the write path)', async (t) => {
  const source = readFileSync(join(process.cwd(), 'src/main/interaction/observe-script.ts'), 'utf8')
  const guards = source
    .split('\n')
    .filter((line) => line.includes("element.type === 'password'") && line.includes('delivery'))
  const echoing = guards.filter((line) => line.includes('actual:')).length
  // No guard at all is also a defect: the read-back would then echo the value for every control.
  const defects = guards.length === 0 ? 1 : echoing

  t.diagnostic(`C27c-read: actEcho=${defects}`)
  assert.equal(guards.length, 1, 'the fill/type read-back needs exactly one password branch')
  assert.equal(defects, 0, 'the password branch must return no value, and the echoing return stays for the rest')
})

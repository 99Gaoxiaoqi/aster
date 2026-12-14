/**
 * @kind behavior
 *
 * `observe` lists what a person could act on. A control inside a collapsed section is not in the list,
 * and the number of controls that were dropped comes back in `warnings` - because "not listed" and
 * "not on the page" must not look the same to the model reading the result.
 *
 * The page half of `observe` is a string that runs in the renderer, so this file runs that string
 * against a small stand-in for the DOM. What is under test is the filter, not the selector engine:
 * the stand-in answers exactly the selectors the script asks for and throws on any other one, so a
 * script that starts querying something new fails here instead of silently matching nothing.
 *
 * Injection (scripts/inject-check.mjs --only C1): delete the visibility skip in observe-script.ts
 * => the collapsed and hidden controls are listed, and the warning that counted them never appears.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { observeScript } from '../src/main/interaction/observe-script'

interface Rect {
  readonly width: number
  readonly height: number
}

interface Style {
  readonly display?: string
  readonly visibility?: string
  readonly opacity?: string
}

interface ElementOptions {
  readonly name: string
  readonly id?: string
  readonly tag?: string
  readonly role?: string
  readonly rect?: Rect
  readonly style?: Style
  readonly children?: readonly FakeElement[]
  readonly wrappedIn?: FakeElement
  readonly shadow?: boolean
}

/** One element with just the surface `observeScript` reads. Anything else is a compile error, not a stub. */
class FakeElement {
  readonly tagName: string
  readonly id: string
  readonly className = ''
  readonly type = ''
  readonly value = ''
  readonly disabled = false
  readonly checked = false
  readonly children: readonly FakeElement[]
  readonly style: Style
  private readonly name: string
  private readonly attributes = new Map<string, string>()
  private readonly rect: Rect
  private readonly wrappedIn: FakeElement | undefined

  /**
   * Attribute writes, recorded rather than ignored: the page script must never stamp a reference into the
   * DOM, and a stand-in that silently accepted `setAttribute` would make that unobservable.
   */
  readonly attributeWrites: Array<{ readonly name: string; readonly value: string }> = []

  constructor(options: ElementOptions) {
    this.name = options.name
    this.id = options.id ?? ''
    this.tagName = (options.tag ?? 'button').toUpperCase()
    this.rect = options.rect ?? { width: 80, height: 32 }
    this.style = options.style ?? {}
    this.children = options.children ?? []
    this.wrappedIn = options.wrappedIn
    this.shadow = options.shadow === true
    if (options.role !== undefined) this.attributes.set('role', options.role)
  }

  get innerText(): string {
    return this.name
  }

  get textContent(): string {
    return this.name
  }

  get shadowRoot(): FakeElement | null {
    return this.shadow === true ? this : null
  }

  private readonly shadow: boolean

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  setAttribute(name: string, value: string): void {
    this.attributeWrites.push({ name, value })
    this.attributes.set(name, value)
  }

  getBoundingClientRect(): Rect {
    return this.rect
  }

  closest(selector: string): FakeElement | null {
    if (selector !== 'label') throw new Error(`the stand-in was asked to climb to ${selector}, which it does not model`)
    return this.wrappedIn ?? null
  }

  contains(other: FakeElement): boolean {
    return other === this || this.children.some((child) => child.contains(other))
  }
}

interface Page {
  readonly document: unknown
  readonly getComputedStyle: (element: FakeElement) => Required<Style>
  readonly location: { readonly href: string }
  readonly CSS: { escape(value: string): string }
}

const INTERACTIVE_PREFIX = 'a[href]'

/** The selectors `observeScript` actually asks for; anything else is a change this stand-in has not seen. */
const fakePage = (controls: readonly FakeElement[], iframes: readonly FakeElement[] = []): Page => {
  const everyElement = [...controls, ...iframes]
  const document = {
    title: 'fixture',
    querySelectorAll(selector: string): FakeElement[] {
      if (selector.startsWith(INTERACTIVE_PREFIX)) return [...controls]
      if (selector === 'iframe') return [...iframes]
      if (selector === '*') return everyElement
      throw new Error(`the stand-in was asked for ${selector}, which it does not model`)
    },
    querySelector(selector: string): FakeElement | null {
      if (!selector.startsWith('label[for=')) throw new Error(`the stand-in was asked for ${selector}, which it does not model`)
      return null
    },
    getElementById(id: string): FakeElement | null {
      return everyElement.find((element) => element.id === id) ?? null
    }
  }
  return {
    document,
    getComputedStyle: (element) => ({ display: 'block', visibility: 'visible', opacity: '1', ...element.style }),
    location: { href: 'https://example.test/' },
    CSS: { escape: (value) => value }
  }
}

/** Run the page script the way the renderer would, minus the renderer. */
const observe = (page: Page): { nodes: Array<{ name: string }>; warnings: string[]; scanned: number } => {
  const script = observeScript({ generation: 0, format: 'dom', limit: 40, start: 0 })
  const sandbox: Record<string, unknown> = {}
  const run = new Function('document', 'getComputedStyle', 'location', 'CSS', 'globalThis', `return (${script})`) as (
    document: unknown,
    getComputedStyle: (element: FakeElement) => Required<Style>,
    location: { href: string },
    CSS: { escape(value: string): string },
    globalThis: Record<string, unknown>
  ) => { nodes: Array<{ name: string }>; warnings: string[]; scanned: number }
  return run(page.document, page.getComputedStyle, page.location, page.CSS, sandbox)
}

const dropped = (warnings: readonly string[]): number | null => {
  const line = warnings.find((warning) => warning.includes('不可见'))
  if (line === undefined) return null
  const match = /^(\d+) /.exec(line)
  return match === null ? null : Number(match[1])
}

test('C1: a control that is not visible is not listed, and the drop is counted', (t) => {
  const shown = new FakeElement({ name: 'Save' })
  const collapsed = new FakeElement({ name: 'Delete', rect: { width: 0, height: 0 } })
  const hidden = new FakeElement({ name: 'Archive', style: { display: 'none' }, rect: { width: 40, height: 20 } })
  const result = observe(fakePage([shown, collapsed, hidden]))

  const invisible = dropped(result.warnings)
  // Printed for scripts/inject-check.mjs: the two numbers this check is about, quoted rather than
  // recomputed by the harness. `not-listed` is arithmetic on the fixture (three controls in, this many out), so it stays a number
  // even when the warning disappears; `invisible` is the count the script reported. C1 needs both: the
  // list drops the control, and the result says how many were dropped.
  const notListed = 3 - result.nodes.length
  t.diagnostic(`C1-observe: listed=${result.nodes.length} not-listed=${notListed} invisible=${invisible ?? 'none'}`)

  // Positive control first: if nothing was listed at all, "only the visible one was listed" would be a
  // statement about an empty list.
  assert.ok(result.scanned >= 1, `the scanning loop saw ${result.scanned} visible control(s); the stand-in is not being read`)
  assert.deepEqual(
    result.nodes.map((node) => node.name),
    ['Save'],
    'the list must contain the visible control only'
  )
  assert.equal(notListed, 2, `two of the three controls must be missing from the list; ${result.nodes.length} were listed`)
  assert.equal(invisible, 2, `two controls are not visible (collapsed, display:none); warnings said ${JSON.stringify(result.warnings)}`)
})

test('C1: a page where nothing was dropped carries no invisibility warning', (t) => {
  const result = observe(fakePage([new FakeElement({ name: 'Save' })]))
  t.diagnostic(`C1-observe-clean: listed=${result.nodes.length} not-listed=${1 - result.nodes.length}`)
  assert.deepEqual(result.nodes.map((node) => node.name), ['Save'])
  // "0 个控件当前不可见" would be noise on every page that has no hidden controls; the warning must be
  // absent, not zero.
  assert.equal(dropped(result.warnings), null, `warnings should not mention invisibility here: ${JSON.stringify(result.warnings)}`)
})

// C6: frames and shadow roots are out of this release's reach, and the answer has to say so. Silence
// reads as "the page is complete", so a person who cannot see a button inside an iframe is told nothing.
// Injection (scripts/inject-check.mjs --only C6): delete the two `warnings.push` lines that count them.
test('C6: iframes and shadow roots are counted in warnings, because they are out of reach', (t) => {
  const control = new FakeElement({ name: 'Save' })
  const frame = new FakeElement({ name: '', tag: 'iframe' })
  const host = new FakeElement({ name: 'Widget', tag: 'div', shadow: true })
  const result = observe(fakePage([control, host], [frame]))
  const frames = result.warnings.filter((line) => line.includes('iframe')).length
  const shadows = result.warnings.filter((line) => line.includes('shadow root')).length
  // Printed before the assertions so a red run still carries the row inject-check reads.
  t.diagnostic(`C6-frames: listed=${result.nodes.length} outOfReach=${frames + shadows} frameWarnings=${frames} shadowWarnings=${shadows}`)
  // The control the stand-in must still list: otherwise "two warnings" could be about a read that failed.
  assert.deepEqual(result.nodes.map((node) => node.name), ['Save', 'Widget'])
  assert.equal(frames, 1, `one iframe was counted as ${frames}: ${JSON.stringify(result.warnings)}`)
  assert.equal(shadows, 1, `one shadow root was counted as ${shadows}: ${JSON.stringify(result.warnings)}`)
})

// C7: a reference is a name in the isolated world, never an attribute in the page. An attribute is
// readable by the site, collides with its own markup, and gives the page a handle to key on.
// Injection (scripts/inject-check.mjs --only C7): `element.setAttribute('data-aster-ref', ref)` inside
// the observe loop.
test('C7: the page script never writes a reference into the DOM', (t) => {
  const save = new FakeElement({ name: 'Save', id: 'save' })
  const cancel = new FakeElement({ name: 'Cancel', id: 'cancel' })
  const result = observe(fakePage([save, cancel]))
  const stamped = [save, cancel].filter((element) => element.hasAttribute('data-aster-ref')).length
  const writes = save.attributeWrites.length + cancel.attributeWrites.length
  // Printed before the assertions so a red run still carries the row inject-check reads.
  t.diagnostic(`C7-refs: refs=${result.nodes.length} stamped=${stamped} writes=${writes}`)
  // Control: references were handed out. Without this, "no attribute" could be about an empty observe.
  assert.equal(result.nodes.length, 2)
  assert.equal(stamped, 0, 'a reference was written into the page DOM as an attribute')
  assert.equal(writes, 0, 'the page script wrote an attribute')
})

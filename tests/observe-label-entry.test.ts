/**
 * @kind behavior
 *
 * `observe` lists what a person could act on, one entry per control. `<label><input></label>` is one
 * control, not two: the label is the input's name, so listing it again would hand the model the same
 * thing twice with two refs, and the second ref would be a box that "clicks" the first one.
 *
 * The page half of `observe` is a string that runs in the renderer, so this file runs that string
 * against a small stand-in for the DOM. The stand-in matches the element list it is given against the
 * selector the script asks for - so adding `label` to that selector really does add a second entry
 * here, instead of silently matching nothing.
 *
 * Injection (scripts/inject-check.mjs --only C2): append `label` to the INTERACTIVE selector in
 * observe-script.ts => the label becomes its own entry, and the page has two entries titled "Email".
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
  readonly tag: string
  readonly role?: string
  readonly wrappedIn?: FakeElement
  readonly style?: Style
}

/** One element with just the surface `observeScript` reads. Anything else is a compile error, not a stub. */
class FakeElement {
  readonly tagName: string
  readonly id = ''
  readonly className = ''
  readonly type = ''
  readonly value = ''
  readonly disabled = false
  readonly checked = false
  readonly shadowRoot = null
  readonly children: readonly FakeElement[] = []
  readonly style: Style
  private readonly name: string
  private readonly attributes = new Map<string, string>()
  private readonly rect: Rect = { width: 80, height: 32 }
  private readonly wrappedIn: FakeElement | undefined

  constructor(options: ElementOptions) {
    this.name = options.name
    this.tagName = options.tag.toUpperCase()
    this.style = options.style ?? {}
    this.wrappedIn = options.wrappedIn
    if (options.role !== undefined) this.attributes.set('role', options.role)
  }

  get innerText(): string {
    return this.name
  }

  get textContent(): string {
    return this.name
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  getBoundingClientRect(): Rect {
    return this.rect
  }

  closest(selector: string): FakeElement | null {
    if (selector !== 'label') throw new Error(`the stand-in was asked to climb to ${selector}, which it does not model`)
    return this.wrappedIn ?? null
  }
}

/**
 * Which of the comma-separated selector parts this element answers to.
 *
 * Only the two shapes the interaction selector uses: a tag token (`button`, `input`, `a[href]`) and
 * `[role=x]`. A part it does not model matches nothing - so an unknown selector can only make this
 * fixture list fewer things, never invent an entry.
 */
const matchesPart = (element: FakeElement, part: string): boolean => {
  const role = /^\[role=([a-z]+)\]$/.exec(part)
  if (role !== null) return element.getAttribute('role') === role[1]
  if (!/^[a-z]/.test(part)) return false
  const tag = /^[a-z]+/.exec(part)?.[0] ?? ''
  return element.tagName.toLowerCase() === tag
}

interface Page {
  readonly document: unknown
  readonly getComputedStyle: (element: FakeElement) => Required<Style>
  readonly location: { readonly href: string }
  readonly CSS: { escape(value: string): string }
}

const INTERACTIVE_PREFIX = 'a[href]'

const fakePage = (elements: readonly FakeElement[]): Page => {
  const document = {
    title: 'fixture',
    querySelectorAll(selector: string): FakeElement[] {
      if (selector.startsWith(INTERACTIVE_PREFIX)) {
        const parts = selector.split(',')
        return elements.filter((element) => parts.some((part) => matchesPart(element, part)))
      }
      if (selector === 'iframe') return []
      if (selector === '*') return [...elements]
      throw new Error(`the stand-in was asked for ${selector}, which it does not model`)
    },
    querySelector(selector: string): FakeElement | null {
      if (!selector.startsWith('label[for=')) throw new Error(`the stand-in was asked for ${selector}, which it does not model`)
      return null
    },
    getElementById(): FakeElement | null {
      return null
    }
  }
  return {
    document,
    getComputedStyle: (element) => ({ display: 'block', visibility: 'visible', opacity: '1', ...element.style }),
    location: { href: 'https://example.test/' },
    CSS: { escape: (value) => value }
  }
}

interface ObservedNode {
  readonly name: string
  readonly tag: string
}

/** Run the page script the way the renderer would, minus the renderer. */
const observe = (page: Page): { nodes: ObservedNode[]; warnings: string[] } => {
  const script = observeScript({ generation: 0, format: 'dom', limit: 40, start: 0 })
  const sandbox: Record<string, unknown> = {}
  const run = new Function('document', 'getComputedStyle', 'location', 'CSS', 'globalThis', `return (${script})`) as (
    document: unknown,
    getComputedStyle: (element: FakeElement) => Required<Style>,
    location: { href: string },
    CSS: { escape(value: string): string },
    globalThis: Record<string, unknown>
  ) => { nodes: ObservedNode[]; warnings: string[] }
  return run(page.document, page.getComputedStyle, page.location, page.CSS, sandbox)
}

/** A label wrapping one input: the shape that must produce a single entry. */
const labelAndInput = (): { label: FakeElement; input: FakeElement } => {
  const label = new FakeElement({ name: 'Email', tag: 'label' })
  const input = new FakeElement({ name: '', tag: 'input', wrappedIn: label })
  return { label, input }
}

test('C2: a label that wraps a control is not listed as a second entry', (t) => {
  const { label, input } = labelAndInput()
  const result = observe(fakePage([input, label]))

  // Printed for scripts/inject-check.mjs: the number of entries, which is the whole claim. Under the
  // injection (`label` in the selector) this becomes 2 with the same name twice.
  t.diagnostic(`C2-observe: entries=${result.nodes.length} names=${result.nodes.map((node) => node.name).join('|')}`)

  assert.equal(result.nodes.length, 1, `one control is one entry; the list was ${JSON.stringify(result.nodes.map((node) => node.tag))}`)
})

test('C2: the entry is the control itself, and it carries the label text as its name', (t) => {
  const { label, input } = labelAndInput()
  const result = observe(fakePage([input, label]))
  t.diagnostic(`C2-observe-entry: tag=${result.nodes[0]?.tag ?? 'none'} name=${result.nodes[0]?.name ?? 'none'}`)

  assert.equal(result.nodes[0]?.tag, 'input', 'the remaining entry must be the input, not the label around it')
  assert.equal(result.nodes[0]?.name, 'Email', 'the input takes its name from the label that wraps it')
})

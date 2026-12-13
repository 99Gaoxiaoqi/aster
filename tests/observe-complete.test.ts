/**
 * @kind behavior
 *
 * `complete` answers one question: did this result reach the end of the list? A page with more controls
 * than one answer can carry comes back `complete: false` and a `next` cursor, and the last page comes
 * back `complete: true` with `next: null`. Writing "these are all of them" onto a truncated list is the
 * quiet failure this pins: the model stops asking, and the remaining controls are never seen.
 *
 * This drives the real `Interaction.observe`, with a `WebContents` stand-in that runs the page script
 * against a small DOM. Both halves matter: the page decides what fits (limit), the caller decides what
 * "complete" means - and only the pair can be wrong in the way this check is about.
 *
 * Injection (scripts/inject-check.mjs --only C5): write `complete: true` into the answer
 * => the first page of a five-control list claims to be the whole list while `next` still says 2.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { Interaction } from '../src/main/interaction/session'

interface Rect {
  readonly width: number
  readonly height: number
}

class FakeElement {
  readonly tagName = 'BUTTON'
  readonly id = ''
  readonly className = ''
  readonly type = ''
  readonly value = ''
  readonly disabled = false
  readonly checked = false
  readonly shadowRoot = null
  readonly children: readonly FakeElement[] = []
  readonly style = {}
  isConnected = true

  private readonly name: string
  private readonly rect: Rect = { width: 80, height: 32 }

  constructor(name: string) {
    this.name = name
  }

  get innerText(): string {
    return this.name
  }

  get textContent(): string {
    return this.name
  }

  getAttribute(): null {
    return null
  }

  getBoundingClientRect(): Rect {
    return this.rect
  }

  closest(): null {
    return null
  }
}

interface Page {
  readonly document: unknown
  readonly getComputedStyle: () => { display: string; visibility: string; opacity: string }
  readonly location: { readonly href: string }
  readonly CSS: { escape(value: string): string }
}

const fakePage = (elements: readonly FakeElement[]): Page => ({
  document: {
    title: 'fixture',
    querySelectorAll(selector: string): FakeElement[] {
      if (selector.startsWith('a[href]')) return [...elements]
      if (selector === 'iframe') return []
      if (selector === '*') return [...elements]
      throw new Error(`the stand-in was asked for ${selector}, which it does not model`)
    },
    querySelector(): null {
      return null
    },
    getElementById(id: string): FakeElement | null {
      return elements.find((element) => element.id === id) ?? null
    }
  },
  getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  location: { href: 'https://example.test/' },
  CSS: { escape: (value) => value }
})

/** A `WebContents` stand-in that really runs the page script, so both halves of the answer are real. */
const fakeContents = (page: Page) => {
  const sandbox: Record<string, unknown> = {}
  return {
    getURL: () => page.location.href,
    getTitle: () => 'fixture',
    executeJavaScriptInIsolatedWorld: async (_world: number, scripts: Array<{ code: string }>) => {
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
        `return (${scripts[0]?.code ?? 'null'})`
      ) as (...args: unknown[]) => Record<string, unknown>
      return fn(
        page.document,
        page.getComputedStyle,
        page.location,
        page.CSS,
        sandbox,
        class {},
        event,
        event,
        { scrollY: 0, scrollBy() {} }
      )
    }
  }
}

test('C5: a truncated list is not complete, and the cursor continues it', async (t) => {
  const controls = ['B1', 'B2', 'B3', 'B4', 'B5'].map((name) => new FakeElement(name))
  const page = fakePage(controls)
  const contents = fakeContents(page)
  const interaction = new Interaction()

  const first = await interaction.observe(1, contents as never, { format: 'dom', limit: 2 })
  t.diagnostic(
    `C5-complete: wrong-complete=${first.complete && first.next !== null ? 1 : 0}` +
      ` first=${first.complete} next=${first.next ?? 'null'} nodes=${first.nodes.length} total=${first.total}`
  )

  // Positive control: the page really holds five controls and this answer really is a page of two.
  assert.equal(first.total, 5, `the page has five controls; the answer says total=${first.total}`)
  assert.equal(first.nodes.length, 2, `limit 2 must return two entries, got ${first.nodes.length}`)
  assert.equal(first.next, 2, `the cursor must say where to continue; it says ${first.next}`)
  assert.equal(first.complete, false, 'a list with a cursor is not complete - "there is more" must not read as "that is all"')

  const last = await interaction.observe(1, contents as never, { format: 'dom', start: 4, limit: 2 })
  assert.equal(last.next, null, 'the final page has nowhere to continue')
  assert.equal(last.complete, true, 'the final page is complete')
})

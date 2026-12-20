/**
 * #271: `act` drives the page through Chromium's own input pipeline (`webContents.debugger` -> `Input.*`)
 * instead of script events.
 *
 * What the page can tell about a person is `event.isTrusted`: `element.click()`, `dispatchEvent(new
 * KeyboardEvent(...))` and the `input`/`change` events the old script fired by hand all arrive untrusted.
 * These tests stand in for the renderer with a fake page and a fake debugger that applies CDP commands the
 * way Chromium does (mouse press fires capture `pointerdown`/`mousedown` on the document; `Input.insertText`
 * inserts at the selection), so the two things can be told apart:
 *
 *   - `element.trustedClicks` only moves when a press/release pair landed on the element at the resolved
 *     point (i.e. a real mouse event the renderer delivered);
 *   - `element.scriptClicks` only moves when `HTMLElement.click()` was called.
 *
 * Pure helper checks (key mapping, command shapes, hit verdict, stable box, settle rule, debugger session)
 * are in the first half, so a broken rule is named by the thing it broke rather than by a fake page.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  clickCommands,
  hitVerdict,
  insertTextCommand,
  isQuietWindow,
  keyCommands,
  parseKeySpec,
  sameBox,
  settleLimit,
  withCdpSession,
  type CdpCommand,
  type CdpSession
} from '../src/main/interaction/cdp-input'
import { ACT_TOTAL_CEILING_MS, Interaction, QUIET_SPAN_MS, STABLE_BOX_MAX_MS } from '../src/main/interaction/session'

// ---------------------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------------------

test('#271 cdp-input: a click is mouseMoved -> mousePressed -> mouseReleased at one CSS point', (t) => {
  const commands = clickCommands({ x: 12.5, y: 40 })
  t.diagnostic(`cdp-click-commands: count=${commands.length}`)
  assert.deepEqual(
    commands.map((entry) => entry.method),
    ['Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent']
  )
  assert.deepEqual(
    commands.map((entry) => entry.params['type']),
    ['mouseMoved', 'mousePressed', 'mouseReleased']
  )
  assert.deepEqual(
    commands.map((entry) => entry.params['x']),
    [12.5, 12.5, 12.5]
  )
  assert.deepEqual(
    commands.map((entry) => entry.params['buttons']),
    [0, 1, 0]
  )
  assert.equal(commands[0]?.params['button'], 'none')
  assert.equal(commands[1]?.params['button'], 'left')
  assert.equal(commands[1]?.params['clickCount'], 1)
  assert.equal(commands[2]?.params['button'], 'left')
})

test('#271 cdp-input: insertText carries the exact text and nothing else', () => {
  assert.deepEqual(insertTextCommand('hello 世界'), { method: 'Input.insertText', params: { text: 'hello 世界' } })
})

test('#271 cdp-input: keys that type carry text, other keys are rawKeyDown, modifiers are CDP bits', (t) => {
  const enter = keyCommands('Enter')
  assert.equal(enter[0]?.params['type'], 'keyDown')
  assert.equal(enter[0]?.params['text'], '\r')
  assert.equal(enter[0]?.params['key'], 'Enter')
  assert.equal(enter[0]?.params['code'], 'Enter')
  assert.equal(enter[0]?.params['windowsVirtualKeyCode'], 13)
  assert.equal(enter[1]?.params['type'], 'keyUp')

  const tab = keyCommands('Tab')
  assert.equal(tab[0]?.params['type'], 'rawKeyDown')
  assert.equal(Object.prototype.hasOwnProperty.call(tab[0]?.params ?? {}, 'text'), false)

  const ctrlA = parseKeySpec('Control+a')
  assert.equal(ctrlA.modifiers, 2)
  assert.equal(ctrlA.def.key, 'a')
  assert.equal(ctrlA.def.text, undefined, 'a shortcut is not a character')
  assert.equal(keyCommands('Control+a')[0]?.params['type'], 'rawKeyDown')

  const shiftA = parseKeySpec('Shift+a')
  assert.equal(shiftA.modifiers, 8)
  assert.equal(shiftA.def.key, 'A')
  assert.equal(shiftA.def.text, 'A')
  assert.equal(shiftA.def.code, 'KeyA')

  assert.equal(parseKeySpec('7').def.code, 'Digit7')
  assert.equal(parseKeySpec('?').def.text, '?')
  t.diagnostic(`cdp-keymap: enter=${enter.length} ctrlA=${keyCommands('Control+a').length}`)
})

test('#271 cdp-input: a hit test passes only when the point lands on the target or inside it', (t) => {
  assert.deepEqual(hitVerdict({ kind: 'target', blocker: null }), { ok: true })
  const other = hitVerdict({ kind: 'other', blocker: 'div.modal "Sign up"' })
  assert.equal(other.ok, false)
  if (!other.ok) assert.match(other.blocker, /div\.modal/)
  const none = hitVerdict({ kind: 'none', blocker: null })
  assert.equal(none.ok, false)
  if (!none.ok) assert.ok(none.blocker.length > 0, 'the refusal names what is at the point')
  t.diagnostic(`cdp-hit: other=${other.ok ? 0 : 1} none=${none.ok ? 0 : 1}`)
})

test('#271 cdp-input: sameBox compares to the pixel, and the settle rule separates loading from idle', (t) => {
  t.diagnostic(`cdp-settle: loadingCeiling=${settleLimit(1_000, 'loading', 3_000)} quietSpan=${QUIET_SPAN_MS}`)
  const box = { left: 10, top: 20, width: 30, height: 40 }
  assert.equal(sameBox(box, { left: 10.4, top: 19.6, width: 30.2, height: 40 }), true)
  assert.equal(sameBox(box, { left: 11, top: 20, width: 30, height: 40 }), false)

  assert.equal(settleLimit(1_000, 'complete', 3_000), 1_000)
  assert.equal(settleLimit(1_000, 'loading', 3_000), 3_000)
  assert.equal(settleLimit(3_000, 'interactive', 3_000), 3_000, 'the ceiling never shrinks mid-window')

  assert.equal(isQuietWindow({ networkIdle: true, readyState: 'complete', silentForMs: QUIET_SPAN_MS, quietSpanMs: QUIET_SPAN_MS }), true)
  assert.equal(isQuietWindow({ networkIdle: false, readyState: 'complete', silentForMs: 5_000, quietSpanMs: QUIET_SPAN_MS }), false)
  assert.equal(isQuietWindow({ networkIdle: true, readyState: 'loading', silentForMs: 5_000, quietSpanMs: QUIET_SPAN_MS }), false)
  assert.equal(isQuietWindow({ networkIdle: true, readyState: 'complete', silentForMs: QUIET_SPAN_MS - 1, quietSpanMs: QUIET_SPAN_MS }), false)
  assert.equal(QUIET_SPAN_MS, 100)
  assert.equal(STABLE_BOX_MAX_MS, 700)
  assert.equal(ACT_TOTAL_CEILING_MS, 18_000)
})

// ---------------------------------------------------------------------------------------------------------
// Debugger session
// ---------------------------------------------------------------------------------------------------------

const sessionSpy = (options: { attached?: boolean; attachError?: Error; sendError?: Error } = {}) => {
  const state = { attached: options.attached ?? false, attachCalls: 0, detachCalls: 0, sent: [] as string[] }
  const session: CdpSession = {
    isAttached: () => state.attached,
    attach: () => {
      state.attachCalls += 1
      if (options.attachError !== undefined) throw options.attachError
      state.attached = true
    },
    detach: () => {
      state.detachCalls += 1
      state.attached = false
    },
    sendCommand: async (method: string): Promise<unknown> => {
      state.sent.push(method)
      if (options.sendError !== undefined) throw options.sendError
      return {}
    }
  }
  return { target: { debugger: session }, state }
}

test('#271 cdp session: attaches when nobody has, detaches afterwards, sends in order', async (t) => {
  const { target, state } = sessionSpy()
  const outcome = await withCdpSession(target, async (send) => {
    for (const command of clickCommands({ x: 1, y: 2 })) await send(command)
    await send(insertTextCommand('x'))
    return 'done'
  })
  t.diagnostic(`cdp-session: attach=${state.attachCalls} detach=${state.detachCalls} sent=${state.sent.length}`)
  assert.deepEqual(outcome, { ok: true, value: 'done' })
  assert.deepEqual(state.sent, [
    'Input.dispatchMouseEvent',
    'Input.dispatchMouseEvent',
    'Input.dispatchMouseEvent',
    'Input.insertText'
  ])
  assert.equal(state.attachCalls, 1)
  assert.equal(state.detachCalls, 1)
  assert.equal(state.attached, false)
})

test('#271 cdp session: an already attached debugger is reused and left attached', async () => {
  const { target, state } = sessionSpy({ attached: true })
  const outcome = await withCdpSession(target, async (send) => {
    await send(insertTextCommand('x'))
    return 1
  })
  assert.equal(outcome.ok, true)
  assert.equal(state.attachCalls, 0, 'attaching over an in-use debugger throws; it must be reused')
  assert.equal(state.detachCalls, 0, 'a debugger this call did not attach is not ours to detach')
  assert.equal(state.attached, true)
})

test('#271 cdp session: an attach failure is returned as a refusal and the work never runs', async (t) => {
  const { target, state } = sessionSpy({ attachError: new Error('Another debugger is already attached') })
  let ran = false
  const outcome = await withCdpSession(target, async () => {
    ran = true
    return 1
  })
  const failed = outcome.ok ? 0 : 1
  t.diagnostic(`cdp-attach-fail: failed=${failed} ran=${ran ? 1 : 0}`)
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(outcome.stage, 'attach')
    assert.match(outcome.detail, /Another debugger/)
  }
  assert.equal(ran, false, 'no command may be sent after a failed attach')
  assert.equal(state.detachCalls, 0)
})

test('#271 cdp session: a send failure is returned with stage send and still detaches', async () => {
  const { target, state } = sessionSpy({ sendError: new Error('Target closed') })
  const outcome = await withCdpSession(target, async (send) => {
    await send(insertTextCommand('x'))
    return 1
  })
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(outcome.stage, 'send')
    assert.match(outcome.detail, /Target closed/)
  }
  assert.equal(state.detachCalls, 1, 'a failed send still releases a debugger this call attached')
})

test('#271 cdp session: a target without a debugger is a refusal, not a throw', async () => {
  const outcome = await withCdpSession({ debugger: undefined } as unknown as { debugger: CdpSession }, async () => 1)
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.equal(outcome.stage, 'attach')
})

// ---------------------------------------------------------------------------------------------------------
// A fake page that can receive real input through a fake debugger
// ---------------------------------------------------------------------------------------------------------

interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

class FakeElementBase {}

class FakeEvent {
  readonly type: string
  constructor(type: string) {
    this.type = type
  }
}

class FakeElement extends FakeElementBase {
  readonly tagName: string
  readonly id = ''
  readonly className: string
  readonly type: string
  readonly disabled = false
  readonly readOnly = false
  readonly checked = false
  readonly isConnected = true
  readonly isContentEditable = false
  readonly textContent: string
  options: FakeElement[] = []
  box: Box
  scrollTop = 0
  /** Clicks delivered as real mouse input (pressed + released on this element at the hit point). */
  trustedClicks = 0
  /** Calls to `HTMLElement.click()`: the script event #271 removes from `act`. */
  scriptClicks = 0
  scrolledIntoView = 0
  focused = false
  events: string[] = []
  onScrollIntoView: (() => void) | null = null
  private readonly attributes = new Map<string, string>()
  private ownValue: string
  private selection: { start: number; end: number } | null = null

  constructor(name: string, tag: string, options: { type?: string; value?: string; box?: Box; className?: string } = {}) {
    super()
    this.textContent = name
    this.tagName = tag.toUpperCase()
    this.type = options.type ?? ''
    this.ownValue = options.value ?? ''
    this.className = options.className ?? ''
    this.box = options.box ?? { left: 20, top: 30, width: 100, height: 40 }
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

  getBoundingClientRect(): Box {
    return this.box
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  closest(): null {
    return null
  }

  contains(node: unknown): boolean {
    return node === this
  }

  focus(): void {
    this.focused = true
  }

  scrollIntoView(): void {
    this.scrolledIntoView += 1
    this.onScrollIntoView?.()
  }

  select(): void {
    this.selection = { start: 0, end: this.value.length }
  }

  setSelectionRange(start: number, end: number): void {
    this.selection = { start, end }
  }

  /** What `Input.insertText` does to a real text control: replace the selection (or append at the caret). */
  insertText(text: string): void {
    const current = this.value
    const start = this.selection === null ? current.length : this.selection.start
    const end = this.selection === null ? current.length : this.selection.end
    this.value = current.slice(0, start) + text + current.slice(end)
    this.selection = { start: start + text.length, end: start + text.length }
  }

  backspace(): void {
    const current = this.value
    const start = this.selection === null ? current.length : this.selection.start
    const end = this.selection === null ? current.length : this.selection.end
    if (start !== end) {
      this.value = current.slice(0, start) + current.slice(end)
      this.selection = { start, end: start }
    } else if (start > 0) {
      this.value = current.slice(0, start - 1) + current.slice(start)
      this.selection = { start: start - 1, end: start - 1 }
    }
  }

  click(): void {
    this.scriptClicks += 1
  }

  dispatchEvent(event: unknown): boolean {
    this.events.push(event instanceof FakeEvent ? event.type : String(event))
    return true
  }
}

interface PageWorld {
  readonly document: {
    readonly title: string
    readonly readyState: string
    querySelectorAll(selector: string): FakeElement[]
    querySelector(selector: string): null
    getElementById(id: string): null
    elementFromPoint(x: number, y: number): FakeElement | null
    addEventListener(type: string, listener: () => void): void
    removeEventListener(type: string, listener: () => void): void
  }
  readonly getComputedStyle: () => { display: string; visibility: string; opacity: string }
  readonly location: { readonly href: string }
  readonly CSS: { escape(value: string): string }
  readonly window: { readonly scrollY: number; scrollBy(dx: number, dy: number): void; innerWidth: number; innerHeight: number }
}

interface DebuggerState {
  attached: boolean
  attachCalls: number
  detachCalls: number
  sent: CdpCommand[]
  failAttach: Error | null
  failOn: string | null
  missClicks: boolean
}

const makeHarness = (element: FakeElement, options: { overlay?: FakeElement | null } = {}) => {
  const sandbox: Record<string, unknown> = {}
  const listeners = new Map<string, Set<() => void>>()
  const overlay = options.overlay ?? null
  const scroll = { y: 0 }
  const at = (x: number, y: number): FakeElement | null => {
    if (overlay !== null) return overlay
    const box = element.getBoundingClientRect()
    return x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height ? element : null
  }
  const world: PageWorld = {
    document: {
      title: 'fixture',
      readyState: 'complete',
      querySelectorAll(selector: string): FakeElement[] {
        if (selector === 'iframe' || selector === '*') return []
        return [element]
      },
      querySelector: () => null,
      getElementById: () => null,
      elementFromPoint: at,
      addEventListener(type: string, listener: () => void): void {
        const set = listeners.get(type) ?? new Set<() => void>()
        set.add(listener)
        listeners.set(type, set)
      },
      removeEventListener(type: string, listener: () => void): void {
        listeners.get(type)?.delete(listener)
      }
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    location: { href: 'https://example.test/' },
    CSS: { escape: (value) => value },
    window: {
      get scrollY() {
        return scroll.y
      },
      scrollBy(_dx: number, dy: number): void {
        scroll.y += dy
      },
      innerWidth: 1280,
      innerHeight: 720
    }
  }

  const execute = (source: string): Record<string, unknown> => {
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
    ) as (...args: unknown[]) => Record<string, unknown>
    return fn(
      world.document,
      world.getComputedStyle,
      world.location,
      world.CSS,
      sandbox,
      FakeElementBase,
      FakeEvent,
      FakeEvent,
      world.window
    )
  }

  const seen: string[] = []
  let afterExecute: ((code: string) => void) | null = null
  const debuggerState: DebuggerState = {
    attached: false,
    attachCalls: 0,
    detachCalls: 0,
    sent: [],
    failAttach: null,
    failOn: null,
    missClicks: false
  }

  const apply = (command: CdpCommand): void => {
    const params = command.params
    if (command.method === 'Input.insertText') {
      element.insertText(String(params['text'] ?? ''))
      return
    }
    if (command.method === 'Input.dispatchKeyEvent') {
      const type = String(params['type'] ?? '')
      if (type === 'keyDown' || type === 'rawKeyDown') {
        if (params['key'] === 'Backspace') element.backspace()
        else if (typeof params['text'] === 'string' && params['text'] !== '\r') element.insertText(params['text'])
      }
      return
    }
    if (command.method === 'Input.dispatchMouseEvent') {
      const type = String(params['type'] ?? '')
      const x = Number(params['x'])
      const y = Number(params['y'])
      if (debuggerState.missClicks) return
      // The renderer's own event path: a real press fires capture pointerdown/mousedown on the document,
      // which is exactly what the click probe listens for. `element.click()` does none of this.
      if (type === 'mousePressed') {
        for (const kind of ['pointerdown', 'mousedown']) {
          for (const listener of [...(listeners.get(kind) ?? [])]) listener()
        }
      }
      if (type === 'mouseReleased') {
        if (at(x, y) === element) element.trustedClicks += 1
      }
    }
  }

  const contents = {
    getURL: () => world.location.href,
    getTitle: () => world.document.title,
    isLoading: () => false,
    debugger: {
      isAttached: (): boolean => debuggerState.attached,
      attach: (): void => {
        debuggerState.attachCalls += 1
        if (debuggerState.failAttach !== null) throw debuggerState.failAttach
        debuggerState.attached = true
      },
      detach: (): void => {
        debuggerState.detachCalls += 1
        debuggerState.attached = false
      },
      sendCommand: async (method: string, params?: object): Promise<unknown> => {
        const command: CdpCommand = { method, params: (params ?? {}) as Readonly<Record<string, unknown>> }
        debuggerState.sent.push(command)
        if (debuggerState.failOn === method) throw new Error('send exploded')
        apply(command)
        return {}
      }
    },
    executeJavaScriptInIsolatedWorld: async (_world: number, scripts: Array<{ code: string }>): Promise<unknown> => {
      const code = scripts[0]?.code ?? ''
      // The settle window's scripts need MutationObserver/documentElement, which this stand-in does not
      // model; the action, measure, probe and readback scripts run against the fake page.
      if (code.includes('new MutationObserver')) return { ok: true }
      if (code.includes('globalThis.__asterMutationCounter') && code.includes('state.read()')) {
        return { count: 0, scrolled: false, ready: 'complete' }
      }
      if (code.includes('globalThis.__asterMutationCounter') && code.includes('state.stop()')) return { ok: true }
      seen.push(code)
      const value = execute(code)
      afterExecute?.(code)
      return value
    }
  }

  return {
    contents: contents as unknown as PageHandle,
    element,
    debugger: debuggerState,
    seen,
    setAfterExecute(next: ((code: string) => void) | null): void {
      afterExecute = next
    },
    listenerCount: (type: string): number => listeners.get(type)?.size ?? 0,
    setOverlay(next: FakeElement | null): void {
      ;(options as { overlay?: FakeElement | null }).overlay = next
    }
  }
}

const noNetwork = () => ({
  available: false,
  reason: 'this test does not model the network',
  cursor: 0,
  entriesAfter: () => []
})

type PageHandle = Parameters<Interaction['act']>[1]

/** One page with one control, observed as `r0` on tab 7. */
const setup = async (element: FakeElement, options: { overlay?: FakeElement | null } = {}) => {
  const harness = makeHarness(element, options)
  const interaction = new Interaction()
  const observed = await interaction.observe(7, harness.contents, { format: 'dom', limit: 40 })
  assert.equal(observed.nodes[0]?.ref, 'r0', 'the fixture has to hand out r0')
  return {
    interaction,
    contents: harness.contents,
    debugger: harness.debugger,
    seen: harness.seen,
    setAfterExecute: harness.setAfterExecute,
    listenerCount: harness.listenerCount,
    element
  }
}

const mouseOf = (sent: readonly CdpCommand[]) => sent.filter((entry) => entry.method === 'Input.dispatchMouseEvent')

// ---------------------------------------------------------------------------------------------------------
// Interaction.act: click / fill / type / press go through the debugger
// ---------------------------------------------------------------------------------------------------------

test('#271 act click: a real mouse click is sent over CDP, and element.click() is never called', async (t) => {
  const element = new FakeElement('Save', 'button')
  const { interaction, contents, debugger: spy } = await setup(element)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'click' }, noNetwork)

  const mouse = mouseOf(spy.sent)
  t.diagnostic(
    `cdp-act-click: trusted=${element.trustedClicks} script=${element.scriptClicks} commands=${spy.sent.length} method=${answer.method}`
  )
  assert.equal(answer.method, 'cdp')
  assert.equal(answer.delivery, 'dispatched')
  assert.deepEqual(
    mouse.map((entry) => entry.params['type']),
    ['mouseMoved', 'mousePressed', 'mouseReleased']
  )
  // Box left 20, top 30, 100x40 -> centre (70, 50).
  assert.equal(mouse[1]?.params['x'], 70)
  assert.equal(mouse[1]?.params['y'], 50)
  assert.equal(mouse[2]?.params['x'], 70)
  assert.equal(element.trustedClicks, 1, 'the press/release pair has to land on the control')
  assert.equal(element.scriptClicks, 0, 'element.click() is the isTrusted:false path this card removes')
  assert.equal(spy.attached, false, 'the debugger this call attached is detached afterwards')
  assert.equal(spy.attachCalls, 1)
})

test('#271 act fill: text goes in as Input.insertText and the readback decides controlState', async (t) => {
  const element = new FakeElement('Search', 'input', { type: 'text', value: 'old words' })
  const { interaction, contents, debugger: spy } = await setup(element)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'fill', value: 'new words' }, noNetwork)

  t.diagnostic(`cdp-act-fill: sent=${spy.sent.map((entry) => entry.method).join(',')} state=${answer.controlState}`)
  assert.equal(spy.sent.length, 1)
  assert.equal(spy.sent[0]?.method, 'Input.insertText')
  assert.deepEqual(spy.sent[0]?.params, { text: 'new words' })
  assert.equal(element.value, 'new words')
  assert.equal(answer.method, 'cdp')
  assert.equal(answer.delivery, 'applied')
  assert.equal(answer.controlState, 'verified')
  assert.equal(answer.actual, 'new words')
  assert.deepEqual(element.events, [], 'no script synthetic input/change: the renderer fires those for real input')
})

test('#271 act fill: an empty fill clears through the keyboard, not the value setter', async () => {
  const element = new FakeElement('Search', 'input', { type: 'text', value: 'old words' })
  const { interaction, contents, debugger: spy } = await setup(element)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'fill', value: '' }, noNetwork)

  assert.deepEqual(
    spy.sent.map((entry) => `${entry.method}:${String(entry.params['type'] ?? '')}:${String(entry.params['key'] ?? '')}`),
    ['Input.dispatchKeyEvent:rawKeyDown:Backspace', 'Input.dispatchKeyEvent:keyUp:Backspace']
  )
  assert.equal(element.value, '')
  assert.equal(answer.controlState, 'verified')
  assert.equal(answer.method, 'cdp')
  assert.deepEqual(element.events, [])
})

test('#271 act type: the caret moves to the end, then text is inserted there', async () => {
  const element = new FakeElement('Note', 'input', { type: 'text', value: 'ab' })
  const { interaction, contents, debugger: spy } = await setup(element)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'type', value: 'cd' }, noNetwork)

  assert.equal(spy.sent.length, 1)
  assert.equal(spy.sent[0]?.method, 'Input.insertText')
  assert.equal(element.value, 'abcd', 'type appends at the end of what the control already held')
  assert.equal(answer.controlState, 'verified')
  assert.equal(answer.actual, 'abcd')
  assert.equal(element.focused, true, 'the control has to have focus for insertText to land in it')
})

test('#271 act press: Enter is a trusted keyDown with text plus a keyUp', async (t) => {
  const element = new FakeElement('Search', 'input', { type: 'text', value: 'shoes' })
  const { interaction, contents, debugger: spy } = await setup(element)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'press', key: 'Enter' }, noNetwork)

  t.diagnostic(`cdp-act-press: sent=${spy.sent.length} method=${answer.method}`)
  assert.deepEqual(
    spy.sent.map((entry) => entry.method),
    ['Input.dispatchKeyEvent', 'Input.dispatchKeyEvent']
  )
  assert.equal(spy.sent[0]?.params['type'], 'keyDown')
  assert.equal(spy.sent[0]?.params['key'], 'Enter')
  assert.equal(spy.sent[0]?.params['text'], '\r')
  assert.equal(spy.sent[1]?.params['type'], 'keyUp')
  assert.equal(answer.method, 'cdp')
  assert.equal(answer.delivery, 'dispatched')
  assert.equal(element.focused, true)
})

// ---------------------------------------------------------------------------------------------------------
// Refusals: blocked, not editable, debugger failure, missed delivery
// ---------------------------------------------------------------------------------------------------------

test('#271 act click: a covered control is refused by the hit test and nothing is sent', async (t) => {
  const element = new FakeElement('Save', 'button')
  const overlay = new FakeElement('Subscribe now', 'div', { className: 'modal' })
  const { interaction, contents, debugger: spy } = await setup(element, { overlay })

  let refused = 0
  try {
    await interaction.act(7, contents, { ref: 'r0', action: 'click' }, noNetwork)
  } catch (error) {
    refused = error instanceof Error && /点不到 r0：div\.modal/.test(error.message) ? 1 : 0
  }
  t.diagnostic(
    `cdp-blocked: refused=${refused} sent=${spy.sent.length} trusted=${element.trustedClicks} script=${element.scriptClicks}`
  )
  assert.equal(refused, 1, 'a covered control is refused, with the blocker named')
  assert.equal(spy.sent.length, 0, 'a point the hit test rejects gets no mouse events at all')
  assert.equal(element.trustedClicks, 0)
  assert.equal(element.scriptClicks, 0)
  assert.equal(spy.attachCalls, 0, 'a blocked target does not even open a debugger')
})

test('#271 act fill: a control that cannot take text is refused before any input', async () => {
  const element = new FakeElement('Save', 'button')
  const { interaction, contents, debugger: spy } = await setup(element)
  await assert.rejects(interaction.act(7, contents, { ref: 'r0', action: 'fill', value: 'x' }, noNetwork), /不能输入/)
  assert.equal(spy.sent.length, 0)
  assert.equal(element.value, '')
})

test('#271 act fill: a disabled control is refused before any input', async () => {
  const element = new FakeElement('Search', 'input', { type: 'text' })
  ;(element as unknown as { disabled: boolean }).disabled = true
  const { interaction, contents, debugger: spy } = await setup(element)
  await assert.rejects(interaction.act(7, contents, { ref: 'r0', action: 'fill', value: 'x' }, noNetwork), /被禁用了/)
  assert.equal(spy.sent.length, 0)
})

test('#271 act click: an attach failure is reported, and does not fall back to element.click()', async (t) => {
  const element = new FakeElement('Save', 'button')
  const { interaction, contents, debugger: spy } = await setup(element)
  spy.failAttach = new Error('Another debugger is already attached')

  let message = ''
  try {
    await interaction.act(7, contents, { ref: 'r0', action: 'click' }, noNetwork)
  } catch (error) {
    message = error instanceof Error ? error.message : ''
  }
  t.diagnostic(`cdp-attach-refusal: scriptClicks=${element.scriptClicks} mentioned=${/真输入通道不可用/.test(message) ? 1 : 0}`)
  assert.match(message, /真输入通道不可用（连接调试接口失败：Another debugger is already attached）/)
  assert.equal(element.scriptClicks, 0, 'the old DOM click must not run as a fallback')
  assert.equal(element.trustedClicks, 0)
  assert.equal(spy.sent.length, 0)
})

test('#271 act click: a send failure is reported, leaves no probe listener behind, and does not fall back', async (t) => {
  const element = new FakeElement('Save', 'button')
  const { interaction, contents, debugger: spy, listenerCount } = await setup(element)
  spy.failOn = 'Input.dispatchMouseEvent'

  await assert.rejects(
    interaction.act(7, contents, { ref: 'r0', action: 'click' }, noNetwork),
    /真输入通道不可用（发送输入命令失败：send exploded）/
  )
  t.diagnostic(`cdp-send-refusal: listeners=${listenerCount('pointerdown')} scriptClicks=${element.scriptClicks}`)
  assert.equal(element.scriptClicks, 0, 'a failed send must not fall back to the script click')
  assert.equal(element.trustedClicks, 0)
  assert.equal(spy.attached, false)
  assert.equal(listenerCount('pointerdown'), 0, 'the armed probe is disarmed when the send fails')
  assert.equal(listenerCount('mousedown'), 0)
})

test('#271 act click: a click that never reached the page is a refusal, not a silent success', async (t) => {
  const element = new FakeElement('Save', 'button')
  const { interaction, contents, debugger: spy, listenerCount } = await setup(element)
  spy.missClicks = true

  let refused = 0
  try {
    await interaction.act(7, contents, { ref: 'r0', action: 'click' }, noNetwork)
  } catch (error) {
    refused = error instanceof Error && /点击没有送达页面/.test(error.message) ? 1 : 0
  }
  t.diagnostic(`cdp-not-delivered: listeners=${listenerCount('pointerdown')} scriptClicks=${element.scriptClicks} refused=${refused}`)
  assert.equal(refused, 1, 'a click the page never received has to be refused, not returned as dispatched')
  assert.equal(element.trustedClicks, 0)
  assert.equal(element.scriptClicks, 0)
  assert.equal(listenerCount('pointerdown'), 0, 'the probe removes its listeners after reading')
  assert.equal(listenerCount('mousedown'), 0)
})

// ---------------------------------------------------------------------------------------------------------
// Paths that stay page JS, and say so
// ---------------------------------------------------------------------------------------------------------

test('#271 act click: an explicit method dom is the legacy opt-in, labelled method dom, and opens no debugger', async (t) => {
  const element = new FakeElement('Save', 'button')
  const { interaction, contents, debugger: spy } = await setup(element)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'click', method: 'dom' }, noNetwork)

  t.diagnostic(`cdp-dom-optin: method=${answer.method} scriptClicks=${element.scriptClicks} attachCalls=${spy.attachCalls}`)
  assert.equal(answer.method, 'dom')
  assert.equal(answer.delivery, 'dispatched')
  assert.equal(element.scriptClicks, 1)
  assert.equal(element.trustedClicks, 0)
  assert.equal(spy.attachCalls, 0)
})

test('#271 act select: a <select> stays on the page-JS path and is reported as method dom', async (t) => {
  const select = new FakeElement('Size', 'select')
  select.options = [
    new FakeElement('Small', 'option', { value: 's' }),
    new FakeElement('Large', 'option', { value: 'l' })
  ]
  const { interaction, contents, debugger: spy } = await setup(select)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'select', value: 'Large' }, noNetwork)

  t.diagnostic(`cdp-select: method=${answer.method} value=${select.value} attachCalls=${spy.attachCalls}`)
  assert.equal(answer.method, 'dom')
  assert.equal(answer.delivery, 'applied')
  assert.equal(select.value, 'l')
  assert.deepEqual(select.events, ['input', 'change'], 'the JS path still fires the events a form expects')
  assert.equal(spy.attachCalls, 0)
})

test('#271 act fill: a date input is written through the JS setter and labelled method dom', async (t) => {
  const date = new FakeElement('Start', 'input', { type: 'date' })
  const { interaction, contents, debugger: spy } = await setup(date)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'fill', value: '2026-12-20' }, noNetwork)

  t.diagnostic(`cdp-date-fill: method=${answer.method} state=${answer.controlState}`)
  assert.equal(answer.method, 'dom')
  assert.equal(answer.controlState, 'verified')
  assert.equal(answer.actual, '2026-12-20')
  assert.equal(date.value, '2026-12-20')
  assert.deepEqual(date.events, ['input', 'change'])
  assert.equal(spy.attachCalls, 0)
})

test('#271 act scroll: scrolling stays an applied page call and says method dom', async () => {
  const feed = new FakeElement('Feed', 'div')
  const { interaction, contents, debugger: spy } = await setup(feed)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'scroll', dy: 300 }, noNetwork)
  assert.equal(answer.method, 'dom')
  assert.equal(answer.delivery, 'applied')
  assert.equal(feed.scrollTop, 300)
  assert.equal(spy.attachCalls, 0)
})

// ---------------------------------------------------------------------------------------------------------
// Geometry: scroll-then-click and the stable-box wait
// ---------------------------------------------------------------------------------------------------------

test('#271 act click: an element below the fold is scrolled into view first, then clicked at its new point', async (t) => {
  const element = new FakeElement('Far', 'button', { box: { left: 20, top: 2000, width: 100, height: 40 } })
  element.onScrollIntoView = () => {
    element.box = { left: 20, top: 200, width: 100, height: 40 }
  }
  const { interaction, contents, debugger: spy } = await setup(element)
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'click' }, noNetwork)

  const press = mouseOf(spy.sent).find((entry) => entry.params['type'] === 'mousePressed')
  t.diagnostic(`cdp-scroll-click: scrolled=${element.scrolledIntoView} y=${String(press?.params['y'])}`)
  assert.equal(answer.method, 'cdp')
  assert.ok(element.scrolledIntoView >= 1, 'the control has to be brought into view before the point is taken')
  assert.equal(press?.params['y'], 220, 'the click uses the point after scrolling (top 200 + 40/2)')
  assert.equal(element.trustedClicks, 1)
})

test('#271 act click: a box that moved after the first reading is re-read before the click lands', async (t) => {
  const element = new FakeElement('Shift', 'button', { box: { left: 20, top: 30, width: 100, height: 40 } })
  const { interaction, contents, debugger: spy, seen, setAfterExecute } = await setup(element)
  let moved = false
  element.getBoundingClientRect = () => ({ left: moved ? 120 : 20, top: 30, width: 100, height: 40 })
  // A late layout shift: the control moves once the resolve script has answered, so the first point (70) is
  // stale and every re-read sees the new box (120 + 50 = 170). Two agreeing re-reads are needed before input.
  setAfterExecute((code) => {
    if (code.includes('mayFillSecret')) moved = true
  })
  const answer = await interaction.act(7, contents, { ref: 'r0', action: 'click' }, noNetwork)

  const press = mouseOf(spy.sent).find((entry) => entry.params['type'] === 'mousePressed')
  const measures = seen.filter((code) => code.includes("phase: 'measured'")).length
  t.diagnostic(`cdp-stable-box: measures=${measures} x=${String(press?.params['x'])}`)
  assert.equal(answer.method, 'cdp')
  assert.ok(measures >= 2, 'the box was re-read until two readings agreed')
  assert.equal(press?.params['x'], 170, 'the click follows the box to its new position, not the stale point (70)')
  assert.equal(element.trustedClicks, 1)
})

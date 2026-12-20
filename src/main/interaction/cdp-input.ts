/**
 * Real input through Chromium's own input pipeline (`webContents.debugger` → `Input.*`), not script events.
 *
 * What this buys is the one thing a page can tell about a person: `event.isTrusted`. `element.click()` and
 * `dispatchEvent(new KeyboardEvent(...))` are script events; a page that records `isTrusted` sees them as
 * automation no matter how the element was found. Mouse presses, keys and text sent over CDP go through the
 * same renderer pipeline as a real keyboard and mouse, so the events arrive trusted.
 *
 * The arithmetic is pure and lives here so it can be tested without a browser: key mapping, the command
 * shapes, the hit-test verdict, the stable-box comparison and the settle window. The coupling to Electron
 * is the narrow `CdpSession` surface, which is also what the fake in the tests implements.
 */

export interface MousePoint {
  readonly x: number
  readonly y: number
}

export interface BoxLike {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface CdpCommand {
  readonly method: string
  readonly params: Readonly<Record<string, unknown>>
}

/** The part of `webContents.debugger` this module uses. Electron's Debugger satisfies it directly. */
export interface CdpSession {
  isAttached(): boolean
  attach(protocolVersion?: string): void
  detach(): void
  sendCommand(method: string, commandParams?: object): Promise<unknown>
}

export interface CdpTarget {
  readonly debugger: CdpSession
}

/** Where a page-side hit test landed. `other` carries a short description of what is in the way. */
export interface HitReport {
  readonly kind: 'target' | 'other' | 'none'
  readonly blocker: string | null
}

export type HitVerdict = { readonly ok: true } | { readonly ok: false; readonly blocker: string }

/**
 * A hit test only passes when the point lands on the target or inside it.
 *
 * `elementFromPoint` returns the topmost element; anything that is neither the target nor a descendant is
 * covering it, and the click would go to that element instead. That is a refusal with the blocker named,
 * never a best-effort click at the point.
 */
export const hitVerdict = (hit: HitReport): HitVerdict => {
  if (hit.kind === 'target') return { ok: true }
  if (hit.kind === 'none') return { ok: false, blocker: '那个点上没有元素' }
  return { ok: false, blocker: hit.blocker ?? '另一个元素' }
}

/** Same box, to the pixel: the two readings a stable box compares. */
export const sameBox = (a: BoxLike, b: BoxLike): boolean =>
  Math.round(a.left) === Math.round(b.left) &&
  Math.round(a.top) === Math.round(b.top) &&
  Math.round(a.width) === Math.round(b.width) &&
  Math.round(a.height) === Math.round(b.height)

/**
 * Mouse commands for one left click, in order: move, press, release.
 *
 * `buttons` is the bitmask Chromium tracks during a drag: 1 while the left button is down, 0 otherwise.
 * `clickCount` is 1 for a single click. Coordinates are the page's CSS pixels.
 */
export const clickCommands = (point: MousePoint, clickCount = 1): readonly CdpCommand[] => [
  { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', clickCount: 0, buttons: 0 } },
  { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount, buttons: 1 } },
  { method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount, buttons: 0 } }
]

export const insertTextCommand = (text: string): CdpCommand => ({
  method: 'Input.insertText',
  params: { text }
})

export interface KeyDef {
  readonly key: string
  readonly code: string
  readonly keyCode: number
  readonly text?: string
}

export interface ParsedKey {
  readonly def: KeyDef
  readonly modifiers: number
}

/** CDP modifier bitmask, the same bits `Input.dispatchKeyEvent` documents. */
const MODIFIERS: Readonly<Record<string, number>> = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 }

const KEYS: Readonly<Record<string, KeyDef>> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 }
}

/**
 * One key spec into what `Input.dispatchKeyEvent` needs.
 *
 * `Enter`, `Tab`, `Escape` … come from the table; a single character becomes its own key with the
 * `KeyA`/`Digit1` code Chromium reports for a physical key. `Control+a` style combinations split on `+`:
 * the last part is the key, the earlier parts set modifier bits. With Control or Meta held the key does
 * not carry text (a shortcut is not a character).
 */
export const parseKeySpec = (spec: string): ParsedKey => {
  const parts = spec.split('+').map((part) => part.trim()).filter(Boolean)
  const keyName = parts[parts.length - 1] ?? spec
  let modifiers = 0
  for (const part of parts.slice(0, -1)) modifiers |= MODIFIERS[part.toLowerCase()] ?? 0
  const known = KEYS[keyName.toLowerCase()]
  if (known !== undefined) return { def: known, modifiers }
  if (keyName.length === 1) {
    const upper = keyName.toUpperCase()
    const code = /[a-z]/i.test(keyName) ? `Key${upper}` : /[0-9]/.test(keyName) ? `Digit${keyName}` : ''
    const shifted = (modifiers & 8) !== 0 && /[a-z]/i.test(keyName) ? upper : keyName
    const text = (modifiers & 6) !== 0 ? undefined : shifted
    const def: KeyDef = { key: shifted, code, keyCode: upper.charCodeAt(0), ...(text === undefined ? {} : { text }) }
    return { def, modifiers }
  }
  return { def: { key: keyName, code: keyName, keyCode: 0 }, modifiers }
}

/**
 * Key down + key up for one press.
 *
 * A key that produces text uses `keyDown` with `text` (Chromium turns that into the character and the
 * default action - Enter submits a form this way); everything else uses `rawKeyDown`, which fires
 * `keydown` without inserting anything.
 */
export const keyCommands = (spec: string): readonly CdpCommand[] => {
  const { def, modifiers } = parseKeySpec(spec)
  const base = { key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, nativeVirtualKeyCode: def.keyCode, modifiers }
  const down = def.text === undefined
    ? { type: 'rawKeyDown', ...base }
    : { type: 'keyDown', ...base, text: def.text, unmodifiedText: def.text }
  return [
    { method: 'Input.dispatchKeyEvent', params: down },
    { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', ...base } }
  ]
}

/**
 * The settle window's own rules as functions, so "why did it stop" is testable without a clock.
 *
 * A document still parsing gets the longer ceiling: a page that is loading will almost never be quiet
 * inside one second, and stopping there would report `settled:false` for every ordinary navigation.
 */
export const settleLimit = (currentLimitMs: number, readyState: string, loadingCeilingMs: number): number =>
  readyState === 'loading' ? Math.max(currentLimitMs, loadingCeilingMs) : currentLimitMs

export const isQuietWindow = (input: {
  readonly networkIdle: boolean
  readonly readyState: string
  readonly silentForMs: number
  readonly quietSpanMs: number
}): boolean => input.networkIdle && input.readyState !== 'loading' && input.silentForMs >= input.quietSpanMs

export type CdpFailure = { readonly ok: false; readonly stage: 'attach' | 'send'; readonly detail: string }
export type CdpOutcome<T> = { readonly ok: true; readonly value: T } | CdpFailure

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Run work on a debugger session, attaching first when nobody else has it attached.
 *
 * `attach` throws when another debugger already owns the target, which is why `isAttached()` is checked
 * first and an existing session is reused without detaching it afterwards. When this call attached, it
 * detaches in `finally`, so a tab that is not being recorded for the network does not keep a debugger
 * attached between actions.
 *
 * Every failure is returned, never swallowed: the caller turns it into an error on `act`, because falling
 * back to script-dispatched events would silently give the page the automation signal this module exists
 * to remove.
 */
export const withCdpSession = async <T>(
  target: CdpTarget,
  work: (send: (command: CdpCommand) => Promise<void>) => Promise<T>
): Promise<CdpOutcome<T>> => {
  const session = target.debugger
  // A webContents without a debugger (or a test stand-in that never modelled one) is a refusal like any
  // other: the caller must not be handed a script-event fallback because the real channel is missing.
  if (!session || typeof session.isAttached !== 'function') {
    return { ok: false, stage: 'attach', detail: '这个 webContents 没有可用的 debugger' }
  }
  let attachedHere = false
  if (!session.isAttached()) {
    try {
      session.attach('1.3')
      attachedHere = true
    } catch (error) {
      return { ok: false, stage: 'attach', detail: errorText(error) }
    }
  }
  try {
    const value = await work(async (command) => {
      await session.sendCommand(command.method, command.params)
    })
    return { ok: true, value }
  } catch (error) {
    return { ok: false, stage: 'send', detail: errorText(error) }
  } finally {
    if (attachedHere) {
      try {
        session.detach()
      } catch {
        // The target may already be gone (closed tab / destroyed webContents); nothing to detach then.
      }
    }
  }
}

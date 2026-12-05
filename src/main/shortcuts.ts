import type { BrowserWindow, Input } from 'electron'
import { ACTIONS, type ActionId, type AppAction } from '../shared/actions'

/**
 * The keyboard path to `ACTIONS`.
 *
 * This module is the only place a key is turned into an action. `src/shared/actions.ts` owns
 * which keys exist; this file owns nothing but the translation, so a key that does not exist
 * in the table cannot start working here by accident.
 *
 * Why `before-input-event` and not `globalShortcut`: a browser's own shortcuts belong to the
 * window that has focus. A global grab would fire while the user is in another application and
 * would keep firing after Aster is hidden - the key would belong to the system, not to the app.
 * `before-input-event` runs before the page sees the keystroke, which is also what lets us stop
 * a page's own handler from acting on a key we already used.
 */

/** The event the renderer listens on. Documented where the renderer is expected to listen. */
export const ACTION_EVENT = 'aster:action'

interface ParsedAccelerator {
  key: string
  cmdOrCtrl: boolean
  control: boolean
  meta: boolean
  shift: boolean
  alt: boolean
}

const MODIFIER_ALIASES: Record<string, 'cmdOrCtrl' | 'control' | 'meta' | 'shift' | 'alt'> = {
  cmdorctrl: 'cmdOrCtrl',
  commandorcontrol: 'cmdOrCtrl',
  ctrl: 'control',
  control: 'control',
  cmd: 'meta',
  command: 'meta',
  super: 'meta',
  meta: 'meta',
  shift: 'shift',
  alt: 'alt',
  option: 'alt'
}

/** Key names as Electron reports them on `Input.key`, lowercased. */
const KEY_ALIASES: Record<string, string> = {
  esc: 'escape',
  return: 'enter',
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  space: ' ',
  plus: '+'
}

const normaliseKey = (value: string): string => {
  const lower = value.toLowerCase()
  return KEY_ALIASES[lower] ?? lower
}

/**
 * `'CmdOrCtrl+Shift+T'` -> parts. Returns null for anything that is not shaped like an
 * accelerator, so a typo in the table fails loudly at the gate (`registerShortcuts` reports it)
 * instead of silently registering nothing.
 */
export const parseAccelerator = (accelerator: string): ParsedAccelerator | null => {
  const parts = accelerator.split('+').map((part) => part.trim()).filter(Boolean)
  if (parts.length === 0) return null
  const parsed: ParsedAccelerator = {
    key: '',
    cmdOrCtrl: false,
    control: false,
    meta: false,
    shift: false,
    alt: false
  }
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()]
    if (modifier) {
      parsed[modifier] = true
      continue
    }
    if (parsed.key) return null
    parsed.key = normaliseKey(part)
  }
  return parsed.key ? parsed : null
}

/**
 * `CmdOrCtrl` is Control on Windows/Linux and Command on macOS. The table says it once; this
 * is the only place that decides what it means on the machine it is running on.
 */
const platformMeta = (): boolean => process.platform === 'darwin'

/**
 * Does this keystroke mean this action? Pure: the same question the tests can ask without a
 * window, a renderer, or a running app.
 */
export const matches = (
  parsed: ParsedAccelerator,
  input: Pick<Input, 'key' | 'control' | 'meta' | 'shift' | 'alt'>,
  isMac = platformMeta()
): boolean => {
  if (normaliseKey(input.key) !== parsed.key) return false
  if (input.shift !== parsed.shift) return false
  if (input.alt !== parsed.alt) return false
  // Modifiers are compared, not merely required: the keystroke must hold exactly the ones the
  // accelerator names. Requiring them and ignoring the rest would let Ctrl+Meta+T match
  // Ctrl+T, which is a different key on every platform that has both.
  const needsControl = parsed.control || (parsed.cmdOrCtrl && !isMac)
  const needsMeta = parsed.meta || (parsed.cmdOrCtrl && isMac)
  return input.control === needsControl && input.meta === needsMeta
}

export interface RegisteredShortcut {
  id: ActionId
  accelerator: string
}

export interface ShortcutReport {
  registered: RegisteredShortcut[]
  /** Actions whose `accelerator` cannot be parsed. Empty is the only healthy value. */
  unparsed: Array<{ id: ActionId; accelerator: string }>
  /** Two actions claiming one key. Empty is the only healthy value. */
  conflicts: Array<{ accelerator: string; ids: ActionId[] }>
}

/**
 * Check the table without a window. Used by `registerShortcuts` and callable on its own, so the
 * gate can read the same verdict the app runs on instead of restating the rule.
 */
export const inspectShortcuts = (actions: readonly AppAction[] = ACTIONS): ShortcutReport => {
  const registered: RegisteredShortcut[] = []
  const unparsed: ShortcutReport['unparsed'] = []
  const byAccelerator = new Map<string, ActionId[]>()
  for (const action of actions) {
    if (!action.accelerator) continue
    const parsed = parseAccelerator(action.accelerator)
    if (!parsed) {
      unparsed.push({ id: action.id, accelerator: action.accelerator })
      continue
    }
    registered.push({ id: action.id, accelerator: action.accelerator })
    const key = action.accelerator.replace(/\s+/g, '').toLowerCase()
    byAccelerator.set(key, [...(byAccelerator.get(key) ?? []), action.id])
  }
  const conflicts = [...byAccelerator.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([accelerator, ids]) => ({ accelerator, ids }))
  return { registered, unparsed, conflicts }
}

/**
 * Wire the table to one window. Returns a disposer, so a window that closes does not leave a
 * listener behind holding a dead `webContents`.
 */
export interface ShortcutBinding {
  dispose: () => void
  attach: (contents: Electron.WebContents) => void
  report: ShortcutReport
}

export const registerShortcuts = (
  win: BrowserWindow,
  actions: readonly AppAction[] = ACTIONS,
  /** Per-action key changes from the settings page. `null` means the user unbound the action. */
  overrides: Readonly<Record<string, string | null>> = {},
  /**
   * An action the main process handles as a key, not as a command: it sees the key's release as well as
   * its press. Returning true means "this keystroke is mine" and the renderer is not told about it.
   * Quitting is the one such action: "hold to quit" is a question about when the key comes up.
   */
  onActionKey?: (id: ActionId, phase: 'down' | 'up') => boolean
): ShortcutBinding => {
  // The table with the overrides applied. Everything below reads this, so an unbound action is
  // simply absent and nothing else has to know about `null`.
  const effective: AppAction[] = actions.map((action) => {
    const override = overrides[action.id]
    if (override === undefined) return action
    return { ...action, accelerator: override }
  })
  const report = inspectShortcuts(effective)
  if (report.unparsed.length > 0 || report.conflicts.length > 0) {
    // Refuse rather than half-register: a keyboard map with a silent hole is worse than none,
    // because the hole is invisible until someone presses the key that stopped working.
    const detail = [
      ...report.unparsed.map((entry) => `${entry.id}: cannot parse "${entry.accelerator}"`),
      ...report.conflicts.map((entry) => `${entry.accelerator}: ${entry.ids.join(' / ')}`)
    ]
    throw new Error(`shortcuts: the action table is not registrable - ${detail.join('; ')}`)
  }

  const bindings = report.registered
    .map((entry) => ({ id: entry.id, parsed: parseAccelerator(entry.accelerator) }))
    .filter((entry): entry is { id: ActionId; parsed: ParsedAccelerator } => entry.parsed !== null)

  const onInput = (event: Electron.Event, input: Input): void => {
    if (input.type !== 'keyDown' && input.type !== 'keyUp') return
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    for (const binding of bindings) {
      if (!matches(binding.parsed, input)) continue
      // An action main handles as a key (quit's hold) is consulted before the default is stopped:
      // preventing the key-down was observed to suppress the key-up on Windows, which would leave the
      // hold with no release to hear.
      if (onActionKey?.(binding.id, input.type === 'keyUp' ? 'up' : 'down') === true) return
      // Claim the keystroke: the page must not also act on it, or Ctrl+W would close a tab
      // and the page would handle a close of its own.
      event.preventDefault()
      // A release is not a command: only the press is sent to the renderer, unless main took both.
      if (input.type === 'keyDown') win.webContents.send(ACTION_EVENT, binding.id)
      return
    }
  }

  /**
   * Every webContents that can hold the keyboard.
   *
   * A tab is a `WebContentsView`, and a view has webContents of its own: `before-input-event`
   * fires on the one that has focus. Attaching only to the window therefore gives a keyboard that
   * works exactly as long as the user is not looking at a page - which is how this shipped once and
   * looked broken in every situation that mattered. Views come and go with tabs, so attaching is a
   * call rather than a one-off subscription.
   */
  const attached = new Set<number>()
  const attach = (contents: Electron.WebContents): void => {
    if (attached.has(contents.id)) return
    attached.add(contents.id)
    contents.on('before-input-event', onInput)
    contents.once('destroyed', () => attached.delete(contents.id))
  }

  attach(win.webContents)
  return {
    report,
    attach,
    dispose: () => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.off('before-input-event', onInput)
      }
    }
  }
}

/**
 * Keyboard decisions for the settings section list (#258), kept out of the component so they can
 * be exercised without a window: roving movement inside the visible result order, the local
 * Ctrl+1..9 jump, and the exemptions that keep a keystroke inside a text field or a nested dialog.
 *
 * Ctrl+1..9 is deliberately not in `src/shared/actions.ts`: it only exists while the settings
 * dialog is open, and the shortcuts pane must not list it. It also yields to any action the
 * shortcut table already places on the same combination (an override included), so a person who
 * rebound something to Ctrl+1 keeps that key.
 */
import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'

export type NavPlatform = 'mac' | 'other'

/** The narrow settings breakpoint, matching the stylesheet's max-width: 860px layout swap. */
export const SETTINGS_NARROW_QUERY = '(max-width: 860px)'

/** True while the narrow layout swaps the wide list (and its hint) for the native select. */
export function useNarrowSettingsNav(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(SETTINGS_NARROW_QUERY).matches
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(SETTINGS_NARROW_QUERY)
    const update = (): void => setNarrow(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return narrow
}

/** Inline so the hint beats `.dialog p` without adding a stylesheet rule. */
export const navHintStyle: CSSProperties = {
  margin: 'auto 0 0',
  padding: '0 12px',
  color: 'var(--ink-faint)',
  fontSize: 'calc(12px * var(--font-scale))'
}

export interface NavKeyEvent {
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
}

export type NavMove = { readonly kind: 'none' } | { readonly kind: 'search' } | { readonly kind: 'focus'; readonly index: number }

/** The next index in a wrapping list, or -1 when there is nothing to move through. */
export const navStep = (index: number, delta: 1 | -1, length: number): number => {
  if (length <= 0) return -1
  return (index + delta + length) % length
}

/** The first or last index of a list, or -1 when it is empty. */
export const navEdge = (edge: 'first' | 'last', length: number): number => {
  if (length <= 0) return -1
  return edge === 'first' ? 0 : length - 1
}

/**
 * Where an arrow/Home/End press in the nav list goes. The first item's ArrowUp goes back to the
 * search field when `firstUpToSearch` is on; ArrowDown still wraps from the last item to the first.
 */
export const navMove = (
  key: string,
  index: number,
  length: number,
  options: { readonly firstUpToSearch: boolean }
): NavMove => {
  if (length <= 0 || index < 0 || index >= length) return { kind: 'none' }
  if (key === 'ArrowDown') return { kind: 'focus', index: navStep(index, 1, length) }
  if (key === 'ArrowUp') {
    if (index === 0 && options.firstUpToSearch) return { kind: 'search' }
    return { kind: 'focus', index: navStep(index, -1, length) }
  }
  if (key === 'Home') return { kind: 'focus', index: navEdge('first', length) }
  if (key === 'End') return { kind: 'focus', index: navEdge('last', length) }
  return { kind: 'none' }
}

/** Where a press in the search field goes: ArrowDown to the first result, ArrowUp to the last. */
export const searchMove = (key: string, length: number): NavMove => {
  if (length <= 0) return { kind: 'none' }
  if (key === 'ArrowDown') return { kind: 'focus', index: navEdge('first', length) }
  if (key === 'ArrowUp') return { kind: 'focus', index: navEdge('last', length) }
  return { kind: 'none' }
}

/** The Ctrl+1..9 digit a keystroke names, or null. Exactly Ctrl plus one digit: no Shift/Alt/Meta. */
export const navDigitFromEvent = (event: NavKeyEvent): number | null => {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null
  if (!/^[1-9]$/.test(event.key)) return null
  return Number(event.key)
}

/** Whether a focus target is a text/choice control whose keys belong to it. */
export const isEditableTarget = (target: unknown): boolean => {
  if (target === null || typeof target !== 'object') return false
  const element = target as {
    tagName?: unknown
    isContentEditable?: unknown
    closest?: (selector: string) => unknown
  }
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (element.isContentEditable === true) return true
  if (typeof element.closest === 'function') {
    return element.closest('[contenteditable=""], [contenteditable="true"]') !== null
  }
  return false
}

/**
 * Whether the event came from a dialog or editor nested inside the settings dialog. The settings
 * dialog itself is the outer boundary; any other dialog ancestor owns the keystroke.
 */
export const isNestedSurface = (target: unknown, settingsDialog: unknown): boolean => {
  if (target === null || typeof target !== 'object') return false
  const element = target as { closest?: (selector: string) => unknown }
  if (typeof element.closest !== 'function') return false
  const nested = element.closest('[role="dialog"], dialog[open]')
  return nested !== null && nested !== undefined && nested !== settingsDialog
}

/** The digit 1..9 an accelerator names on this platform, or null when it is not Ctrl+digit. */
export const controlDigitOfAccelerator = (accelerator: string | null, platform: NavPlatform): number | null => {
  if (accelerator === null || accelerator.trim() === '') return null
  const parts = accelerator
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
  let control = false
  let meta = false
  let shift = false
  let alt = false
  let key = ''
  for (const part of parts) {
    if (part === 'cmdorctrl' || part === 'commandorcontrol') {
      if (platform === 'mac') meta = true
      else control = true
      continue
    }
    if (part === 'ctrl' || part === 'control') {
      control = true
      continue
    }
    if (part === 'cmd' || part === 'command' || part === 'meta' || part === 'super') {
      meta = true
      continue
    }
    if (part === 'shift') {
      shift = true
      continue
    }
    if (part === 'alt' || part === 'option') {
      alt = true
      continue
    }
    key = part
  }
  if (!control || meta || shift || alt) return null
  return /^[1-9]$/.test(key) ? Number(key) : null
}

export interface KeybindingRowLike {
  readonly accelerator: string | null
  readonly override: string | null
}

/**
 * The digits 1..9 an action already occupies, override first — the same effective key the shortcuts
 * pane shows (`override ?? accelerator`). The settings dialog yields those digits back to the app.
 */
export const reservedNavDigits = (rows: readonly KeybindingRowLike[], platform: NavPlatform): ReadonlySet<number> => {
  const digits = new Set<number>()
  for (const row of rows) {
    const digit = controlDigitOfAccelerator(row.override ?? row.accelerator, platform)
    if (digit !== null) digits.add(digit)
  }
  return digits
}

/** The platform the renderer is running on, matching `currentAcceleratorPlatform` without importing it. */
export const navPlatform = (): NavPlatform =>
  typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '') ? 'mac' : 'other'

/**
 * What a window is, and where a link that asks for a window goes.
 *
 * Kept free of Electron imports: the main process, the preload's type surface and the tests all read
 * this file. The rules here are the contract in `docs/window-model.md`; the registry, the session
 * choice and the renderer implement it.
 */

import type { Rect } from './types'

/** The three kinds the app creates. A window's kind never changes. */
export type WindowKind = 'regular' | 'private' | 'little'

/** Where a link that opens a new window lands when the source is a regular window. */
export type NewWindowTarget = 'little' | 'tab'

/** A Little Window's default and minimum shape, in device-independent pixels. */
export const LITTLE_DEFAULT = { width: 520, height: 720 } as const
export const LITTLE_MIN = { width: 320, height: 240 } as const

/** A display's work area, in Electron's screen coordinates. */
export interface WorkArea {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * What a `setWindowOpenHandler` disposition means for a window of `source`.
 *
 * `tab` keeps one navigation model in the source window; `little` is the reading window; `same`
 * navigates the source window's single page; `ignore` refuses the request.
 */
export type WindowOpenTarget =
  | { readonly kind: 'tab'; readonly active: boolean }
  | { readonly kind: 'little' }
  | { readonly kind: 'same' }
  | { readonly kind: 'ignore' }

/**
 * The one decision. Dispositions Electron does not name (a future value) are treated as popups,
 * which is the conservative reading: a popup you did not recognise is still a new window.
 */
export const routeWindowOpen = (
  source: WindowKind,
  disposition: string,
  newWindowTarget: NewWindowTarget
): WindowOpenTarget => {
  if (disposition === 'save-to-disk') return { kind: 'ignore' }
  if (source === 'little') return { kind: 'same' }
  // A private page stays in its own window: a popup routed elsewhere would leave the private session.
  if (source === 'private') return { kind: 'tab', active: disposition !== 'background-tab' }
  if (disposition === 'new-window' || disposition === 'other') {
    return newWindowTarget === 'little' ? { kind: 'little' } : { kind: 'tab', active: true }
  }
  return { kind: 'tab', active: disposition !== 'background-tab' }
}

/**
 * A Little Window centred on the display the pointer is on, clamped into its work area.
 *
 * A requested size is honoured when it is sane; the position is never taken from the page, because a
 * popup that can place itself can place itself on another display.
 */
export const littleWindowBounds = (area: WorkArea, requested?: { width?: number; height?: number }): Rect => {
  const usableWidth = Math.max(LITTLE_MIN.width, area.width)
  const usableHeight = Math.max(LITTLE_MIN.height, area.height)
  const width = Math.max(
    LITTLE_MIN.width,
    Math.min(Math.round(requested?.width ?? LITTLE_DEFAULT.width), usableWidth)
  )
  const height = Math.max(
    LITTLE_MIN.height,
    Math.min(Math.round(requested?.height ?? LITTLE_DEFAULT.height), usableHeight)
  )
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height
  }
}

/** The in-memory partition a private window owns. No `persist:` prefix is the whole mechanism. */
export const privatePartitionFor = (id: string): string => `aster-private-${id}`

/** Only regular windows are written to the session and bounds files. */
export const isRestorableWindow = (kind: WindowKind): boolean => kind === 'regular'

/** Only regular windows are visible to extensions and agent tools. */
export const isAgentVisibleWindow = (kind: WindowKind): boolean => kind === 'regular'

/**
 * New-window target reads a persisted settings value. Unknown values are the safe default, not an
 * error: a file written by a newer build must not make links stop opening.
 */
export const parseNewWindowTarget = (raw: unknown): NewWindowTarget =>
  raw === 'tab' ? 'tab' : 'little'

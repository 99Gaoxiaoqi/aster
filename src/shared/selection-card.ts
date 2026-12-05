/**
 * What the selection card is, where it goes, and what main hands its generated page.
 *
 * The card is a native view over the page, like Quick Look, because the shell's DOM is painted under a
 * tab's view: nothing the renderer draws can appear over a page. Its place is arithmetic on two
 * rectangles - the page's area and the selection's box - so it is a pure function here rather than
 * numbers spread through the manager.
 */
import type { Rect } from './types'

export type SelectionTaskKind = 'explain' | 'ask' | 'rewrite'

/** What the card asks for. `language` is the interface language, decided in main. */
export interface SelectionTaskRequest {
  readonly kind: SelectionTaskKind
  readonly text: string
  readonly language: 'zh-CN' | 'en'
}

/** One card as the generated page draws it. `answer` is absent while the model is still working. */
export interface SelectionCardData {
  readonly id: string
  readonly kind: SelectionTaskKind
  readonly text: string
  readonly status: 'loading' | 'done' | 'error'
  readonly answer?: string
  readonly error?: string
  /** The outcome of an apply, shown in place instead of pretending the page changed. */
  readonly notice?: string
  /** Whether the selection was in a field the card may write back to (not a password field). */
  readonly editable: boolean
}

export const SELECTION_CARD_URL = 'aster://selection-card'

export const SELECTION_CARD_SIZE = { width: 420, height: 320 } as const

const GAP = 10
const MARGIN = 10

const clamp = (value: number, min: number, max: number): number => (max < min ? min : Math.min(Math.max(value, min), max))

/**
 * Place the card under the selection, or above it when the page has no room below.
 *
 * The card is one per window and never wider than the page area, so a narrow split pane gets a narrow
 * card rather than one that covers its neighbour. Everything is clamped into the area: a selection at
 * the bottom edge is the normal case, not an exception.
 */
export const placeSelectionCard = (
  anchor: Rect,
  area: Rect,
  size: { readonly width: number; readonly height: number } = SELECTION_CARD_SIZE
): Rect => {
  const width = Math.max(1, Math.min(size.width, area.width - 2 * MARGIN))
  const height = Math.max(1, Math.min(size.height, area.height - 2 * MARGIN))
  const below = anchor.y + anchor.height + GAP
  const above = anchor.y - GAP - height
  const fitsBelow = below + height <= area.y + area.height - MARGIN
  const top = fitsBelow || above < area.y + MARGIN ? below : above
  return {
    x: Math.round(clamp(anchor.x, area.x + MARGIN, area.x + area.width - width - MARGIN)),
    y: Math.round(clamp(top, area.y + MARGIN, area.y + area.height - height - MARGIN)),
    width: Math.round(width),
    height: Math.round(height)
  }
}

/**
 * The Quick Look card: a link opened over the page it was clicked on.
 *
 * Four rectangles, and every one of them has a reason to be a pure function:
 *
 *   the card       a share of the page's width with room kept beside it for its two controls, so the
 *                  controls are never drawn over the page the card is showing;
 *   the controls   a column just right of the card, from the card's top;
 *   the page behind  0.97 of itself, about its centre - the card has to read as a card *over* a page,
 *                  and a page at the same size reads as a second tab in front of the first;
 *   the origin     where the card grows from: the link's own box, kept inside the page, or a small box
 *                  in the middle when the card was opened from a menu rather than a click.
 *
 * All rectangles are in the window's content coordinates - the same space `WebContentsView#setBounds`
 * takes - so no caller has to translate between two origins.
 */
import type { Rect } from './types'

export const QUICK_LOOK = {
  /** The card's width as a share of the page's (the shape Zen's Glance settled on). */
  widthRatio: 0.8,
  /** Room kept beside the card, each side, so the controls have a column of their own. */
  sideRoom: 56,
  /** From the page's top and bottom edges. */
  margin: 12,
  /** The controls' column, this far from the card's right edge. */
  controlsGap: 8,
  /** Two 32px buttons stacked with a 6px gap. */
  controlsHeight: 70,
  /** The page behind the card: a little smaller. */
  behindScale: 0.97,
  /** The card's corners, matching the panels'. */
  radius: 10
} as const

/** The card's controls page. Served by main, so it needs no bridge and no network. */
export const QUICK_LOOK_CONTROLS_URL = 'aster://quick-look'

/**
 * The page-side link relay's two channels.
 *
 * Main pushes whether plain clicks should be looked at; the page reports one click with the link's box.
 * A page never asks for the setting - it is told - so a page cannot turn the feature on for itself.
 */
export const LINK_MODE_CHANNEL = 'aster:page:link-mode'
export const LINK_CLICK_CHANNEL = 'aster:page:link-click'

export interface LinkClickReport {
  readonly url: string
  /** The link's box in CSS pixels, relative to the page's viewport. */
  readonly rect: Rect
}

/** Read a page's click report. Anything malformed is refused, as it crossed a trust boundary. */
export const linkClickReportOf = (payload: unknown): LinkClickReport | null => {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const record = payload as Record<string, unknown>
  const url = typeof record.url === 'string' ? record.url : ''
  if (!/^https?:\/\//i.test(url)) return null
  const rect = record.rect
  if (rect === null || typeof rect !== 'object' || Array.isArray(rect)) return null
  const box = rect as Record<string, unknown>
  const values = [box.x, box.y, box.width, box.height]
  if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) return null
  const [x, y, width, height] = values as [number, number, number, number]
  if (width <= 0 || height <= 0 || url.length > 4000) return null
  return { url, rect: { x, y, width, height } }
}

/**
 * The card's four phases, and the two transitions that race.
 *
 * Opening takes a quarter of a second, which is long enough for the pointer to click the link again
 * or press Esc. Both events can arrive while the opening animation is still stepping, so the answer
 * is a rule rather than an if-chain in two places: a close request during `opening` wins, and the
 * opening animation's completion can never move the card back to `open` afterwards. Exported so the
 * race can be tested without a window or a native view.
 */
export type QuickLookPhase = 'opening' | 'open' | 'closing' | 'gone'

/** Closing is terminal: a second close, a close while gone, and a close while opening all agree. */
export const quickLookClosePhase = (phase: QuickLookPhase): QuickLookPhase =>
  phase === 'closing' || phase === 'gone' ? phase : 'closing'

/** Only opening becomes open. A stale opening completion after a close is a no-op. */
export const quickLookSettlePhase = (phase: QuickLookPhase): QuickLookPhase =>
  phase === 'opening' ? 'open' : phase

/**
 * Which key closes the card, if any.
 *
 * Esc and Ctrl+W mean "close what is in front", and the card is in front. Ctrl+O is what the card's
 * own control advertises for "open as a tab", so the key and the button have to do the same thing.
 * `before-input-event` runs before the page sees the key, so a page's own Esc handling does not get
 * a vote here: the card is a glance, and one key back to the page is the deal it offers. A page that
 * wants Esc for itself still has it after the card is gone.
 */
export const quickLookKey = (input: {
  readonly key: string
  readonly control: boolean
  readonly meta: boolean
}): 'close' | 'promote' | null => {
  if (input.key === 'Escape') return 'close'
  const chord = input.key.toLowerCase()
  if (chord === 'w' && (input.control || input.meta)) return 'close'
  if (chord === 'o' && (input.control || input.meta)) return 'promote'
  return null
}

const atLeastOne = (value: number): number => Math.max(1, Math.round(value))

/** The card's box inside a page's place. */
export const cardRect = (area: Rect): Rect => {
  const width = Math.round(
    Math.min(area.width * QUICK_LOOK.widthRatio, area.width - 2 * QUICK_LOOK.sideRoom)
  )
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + QUICK_LOOK.margin),
    width: atLeastOne(width),
    height: atLeastOne(area.height - 2 * QUICK_LOOK.margin)
  }
}

/** The controls' column, just right of the card. */
export const controlsRect = (card: Rect): Rect => ({
  x: Math.round(card.x + card.width + QUICK_LOOK.controlsGap),
  y: card.y,
  width: Math.max(1, QUICK_LOOK.sideRoom - QUICK_LOOK.controlsGap),
  height: Math.min(QUICK_LOOK.controlsHeight, card.height)
})

/** The page behind the card: .97 of itself, about its centre. */
export const behindRect = (area: Rect): Rect => {
  const width = Math.max(1, Math.round(area.width * QUICK_LOOK.behindScale))
  const height = Math.max(1, Math.round(area.height * QUICK_LOOK.behindScale))
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height
  }
}

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high)

/**
 * Where the card grows from and closes back into.
 *
 * A link's box is clamped into the page rather than trusted: it comes from a page-side report or from
 * a menu event, and either can name a rectangle outside the view momentarily (a scrolled page, a
 * resized window). Without a box, a small centred one - the card then grows from the middle, which is
 * what a menu command looks like it should do.
 */
export const originRect = (link: Rect | null, area: Rect): Rect => {
  const width = 48
  const height = 32
  if (link === null || link.width <= 0 || link.height <= 0) {
    return {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height
    }
  }
  const clampedWidth = Math.min(link.width, area.width)
  const clampedHeight = Math.min(link.height, area.height)
  return {
    x: Math.round(clamp(link.x, area.x, area.x + area.width - clampedWidth)),
    y: Math.round(clamp(link.y, area.y, area.y + area.height - clampedHeight)),
    width: atLeastOne(clampedWidth),
    height: atLeastOne(clampedHeight)
  }
}

export interface QuickLookLayout {
  readonly card: Rect
  readonly controls: Rect
  readonly behind: Rect
  readonly origin: Rect
}

export const quickLookLayout = (area: Rect, origin: Rect | null): QuickLookLayout => {
  const card = cardRect(area)
  return { card, controls: controlsRect(card), behind: behindRect(area), origin: originRect(origin, area) }
}

/**
 * Whether a plain click on a link should open a Quick Look instead of navigating.
 *
 * The setting is the first condition and it is off by default: a browser that changes where a click
 * takes you without being asked has broken the one gesture everybody already knows. Modifier clicks
 * keep their meaning (Ctrl opens a background tab, Shift a window), and only a page with a real site
 * can be looked at.
 */
export interface LinkClick {
  readonly url: string
  readonly button: number
  readonly modifier: boolean
}

export const opensQuickLook = (enabled: boolean, click: LinkClick): boolean => {
  if (!enabled || click.button !== 0 || click.modifier) return false
  try {
    const url = new URL(click.url)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * The address of the link the pointer or the keyboard rests on, and where its small pill goes.
 *
 * Chrome shows this at the page's foot; Aster does the same with a native view over the page, because a
 * DOM element cannot paint over a `WebContentsView`. The arithmetic lives here, free of Electron, so the
 * one thing that is easy to get wrong - the pill landing under the pointer that summoned it - is checked
 * without opening a window.
 *
 * All rectangles are in the window's content coordinates: the page's box and the pill's box mean the same
 * thing to the caller that sets a view's bounds.
 */

export interface LinkStatusBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface LinkStatusPoint {
  readonly x: number
  readonly y: number
}

/**
 * The pill's height, the transparent room around it for its shadow, and the pointer gap at which it moves
 * out of the way. The waits are Chrome's: enough to tell a resting pointer from one crossing the page,
 * and enough for a long address to be read before the pill widens.
 */
export const LINK_STATUS = {
  /** The visible pill, without its shadow room. */
  pillHeight: 24,
  /** Transparent room on each side, inside the view, so the shadow is never clipped. */
  shadowRoom: 8,
  /** The text inset on each side, inside the pill. */
  textInset: 8,
  /** How near the pointer may come before the pill treats it as pointing at the pill. */
  pointerGap: 12,
  /** Before the pill appears. */
  appearAfterMs: 80,
  /** After the pointer leaves the link, before the pill goes. */
  stayAfterMs: 250,
  /** Before an address too long for a third of the page is given the page's width. */
  widenAfterMs: 1600
} as const

/** A data: URL can be megabytes; nothing past this is useful to read and costly to lay out. */
const LONGEST = 2000

/** Characters that would be invisible or would reorder the address around them. */
const UNREADABLE = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/u
const BIDI_DIRECTIONAL =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}]/u
const BLANK_BRAILLE = String.fromCodePoint(0x2800)

/**
 * Percent-encoded UTF-8 runs, decoded where the result is readable.
 *
 * A path written in Chinese reads in Chinese; a run that decodes to a control, a space, a direction
 * mark or a filler character stays encoded, because showing those changes what the rest of the address
 * appears to say. A run that is not valid UTF-8 is left exactly as it was.
 */
const decodeReadableRuns = (value: string): string =>
  value.replace(/(?:%[89a-f][0-9a-f])+/gi, (run) => {
    let decoded: string
    try {
      decoded = decodeURIComponent(run)
    } catch {
      return run
    }
    return Array.from(decoded, (character) =>
      UNREADABLE.test(character) || BIDI_DIRECTIONAL.test(character) || character === BLANK_BRAILLE
        ? encodeURIComponent(character)
        : character
    ).join('')
  })

/**
 * What the pill says for one link target.
 *
 * The scheme is kept - `http` and `https` are not the same promise - and a user name and password in the
 * address are dropped: they are credentials, not a destination. The host keeps Chromium's punycode,
 * because showing a homograph as pretty text would make the pill lie about where the link goes.
 */
export const linkStatusText = (target: string): string => {
  let address = target.slice(0, LONGEST)
  if (/^(https?|ftp|wss?):/i.test(address)) address = address.replace(/^([a-z]+:\/\/)[^/?#]*@/i, '$1')
  return decodeReadableRuns(address)
}

/** Whether a point is within a box, widened by `by` on every side. */
const inside = (point: LinkStatusPoint, box: LinkStatusBox, by: number): boolean =>
  point.x >= box.x - by &&
  point.x < box.x + box.width + by &&
  point.y >= box.y - by &&
  point.y < box.y + box.height + by

export interface LinkStatusPlacementInput {
  /** The box of the page the link is in: a tab's whole area, or one half of a split. */
  readonly area: LinkStatusBox
  /** The width the address needs, pill text and its own insets, without the shadow room. */
  readonly width: number
  /** The pill has had its moment; an address too long for a third of the page may use the whole page. */
  readonly widened: boolean
  /** Where the real pointer is, in the same coordinates; null when it is not known. */
  readonly pointer: LinkStatusPoint | null
}

/**
 * Where the pill goes, or null when there is nowhere clear of the pointer.
 *
 * Bottom-left first, as Chrome does. If the pointer is there the pill moves to the bottom-right; if that
 * is no clearer either (a page narrower than twice the pointer gap), it does not show at all. A view
 * cannot let a click through, so the only honest options are "somewhere else" and "not here".
 */
export const placeLinkStatus = (input: LinkStatusPlacementInput): LinkStatusBox | null => {
  const { area, pointer } = input
  const { pillHeight, shadowRoom, pointerGap } = LINK_STATUS
  const boxAt = (cap: number): LinkStatusBox | null => {
    const width = Math.ceil(Math.min(input.width + 2 * shadowRoom, cap, area.width))
    const height = pillHeight + 2 * shadowRoom
    const y = area.y + area.height - height - shadowRoom
    if (y < area.y) return null
    const left = { x: area.x, y, width, height }
    const right = { x: area.x + area.width - width, y, width, height }
    return [left, right].find((candidate) => pointer === null || !inside(pointer, candidate, pointerGap)) ?? null
  }
  // A third of the page, but never so narrow that a normal address is unreadable at once.
  const narrowCap = Math.max(280, area.width / 3)
  return (input.widened ? boxAt(area.width) : null) ?? boxAt(narrowCap)
}

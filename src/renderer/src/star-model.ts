/**
 * The bookmark confirmation bar under the address bar.
 *
 * It exists because the star is one control with two jobs - save, and say what was saved - and the
 * second one used to be an OS notification, which both interrupted the person and was invisible while
 * the window had focus. The bar is in the shell, under the field it is about, for 2.5 seconds.
 *
 * Same one-slot rule as the toast: a second press replaces the message rather than stacking another.
 */
export type StarNoticeKind = 'saved' | 'failed' | 'remove-failed'

export interface StarNotice {
  readonly id: number
  readonly kind: StarNoticeKind
  readonly url: string
  readonly title: string
}

/** How long the bar stays before it hides itself. */
export const STAR_BAR_MS = 2500

export const starNoticeAfter = (
  current: StarNotice | null,
  kind: StarNoticeKind,
  url: string,
  title: string
): StarNotice => ({ id: (current?.id ?? 0) + 1, kind, url, title })

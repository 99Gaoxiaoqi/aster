/**
 * Which pages get a thumbnail preview, how big it is, and what leaves when the cache is full.
 *
 * A preview is a screenshot of somebody's page. Two rules follow from that and neither is cosmetic:
 *
 *   Internal pages are never captured. `aster://`, `about:`, `chrome:` and `devtools:` render our own interface or
 *   the browser's chrome; a screenshot of them is either useless or a picture of the user's own settings, and it
 *   would sit in memory as a data url.
 *
 *   Dark mode captures on dark. A thumbnail is shown on the same tab strip as the tab, so a light screenshot in a
 *   dark window reads as a white flash - the shape of bug that gets described as "the preview is broken" rather
 *   than "the background is wrong".
 *
 * The cache is a cap, not a policy: when the twenty-fifth page is captured, the oldest one leaves. That number is
 * exported so the eviction rule and any test that asserts it agree on the same constant.
 */

/** Kaze captures at 640 wide; wide enough to read, cheap enough to keep two dozen of. */
export const PREVIEW_WIDTH = 640

/** Hard cap. Exported so the caller, the eviction code and the tests cannot disagree. */
export const MAX_PREVIEWS = 24

export interface PreviewEntry {
  readonly url: string
  /** A `data:image/png;base64,...` string, ready for an `<img src>`. */
  readonly dataUrl: string
  readonly capturedAt: number
  readonly width: number
}

export type PreviewTheme = 'light' | 'dark'

/**
 * Whether this page can be previewed at all.
 *
 * `http(s)` only: a `file:` page could be a private document, and an internal page is not a page the person is
 * browsing. The check is on the scheme rather than a substring so `https://example.com/aster://` is still fine.
 */
export const canPreview = (url: string): boolean => /^https?:\/\//i.test(url.trim())

/** The background a capture should use, so the thumbnail matches the window it is shown in. */
export const previewTheme = (prefersDark: boolean): PreviewTheme => (prefersDark ? 'dark' : 'light')

/**
 * Insert or replace one preview, evicting the oldest entry when the cap is exceeded.
 *
 * Replacing on the same url matters: a page that was screenshotted an hour ago and is screenshotted again must not
 * appear twice, and must not be evicted next just because its first capture was old.
 */
export const upsertPreview = (
  entries: readonly PreviewEntry[],
  next: PreviewEntry,
  max: number = MAX_PREVIEWS
): PreviewEntry[] => {
  const kept = entries.filter((entry) => entry.url !== next.url)
  kept.push(next)
  kept.sort((a, b) => a.capturedAt - b.capturedAt)
  return kept.slice(Math.max(0, kept.length - Math.max(0, max)))
}

/** The preview for a url, or `undefined` when it was never captured (or has since been evicted). */
export const previewFor = (entries: readonly PreviewEntry[], url: string): PreviewEntry | undefined =>
  entries.find((entry) => entry.url === url)

/**
 * Build an entry from a capture, or `undefined` when the capture should not be kept.
 *
 * An empty data url is a real outcome: `capturePage` can resolve with an empty image for a page that has not
 * painted yet. Storing it would show a blank thumbnail that looks like a broken page, and there is no way to tell
 * the two apart afterwards, so it is dropped here where the reason is still known.
 */
export const toPreviewEntry = (
  url: string,
  dataUrl: string,
  capturedAt: number,
  width: number = PREVIEW_WIDTH
): PreviewEntry | undefined => {
  if (!canPreview(url)) return undefined
  if (!dataUrl.startsWith('data:image/')) return undefined
  return { url, dataUrl, capturedAt, width }
}

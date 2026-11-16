/**
 * Zoom arithmetic, with no Electron in it.
 *
 * Everything a zoom feature can get wrong is decided here, not in the window: how far a step goes,
 * what happens at the ends of the range, and what a "site" is. Keeping it as plain functions is the
 * only way any of it can be tested - the moment a value has to travel through `webContents` to be
 * checked, the check stops existing and the feature ships on "it looked right once".
 *
 * Three decisions worth writing down, because each has a plausible alternative:
 *
 *   Clamp, do not reject. A stored `0.1` or a repeated `+` at the ceiling means "as small as allowed"
 *   - the intent is clear and refusing it would leave the tab at whatever it was. `settings-store.ts`
 *     clamps the font scale for the same reason, and the two must not disagree about the philosophy.
 *
 *   Steps multiply, they do not add. Zoom levels are relative: from 150%, one notch back should be the
 *   same *proportion* back as from 50%, or the control feels like it stops working at the top of the
 *   range. Multiplication also keeps every value reachable from 1 by pressing the same key the same
 *   number of times in both directions.
 *
 *   Round before storing. `1.1 ** 3` is 1.3310000000000004, and a settings file full of that reads
 *   like a bug even when nothing is wrong. Three decimals is finer than any display and coarse enough
 *   that reset-to-1 is exactly 1.
 */

/** Below this the page is unreadable; above it, one word fills the window. */
export const ZOOM_MIN = 0.25
export const ZOOM_MAX = 5

/** One notch. 1.1 is Chrome's step, and it makes 5 reachable in about 17 presses from 1. */
export const ZOOM_STEP = 1.1

const DECIMALS = 3

const round = (value: number): number => Number(value.toFixed(DECIMALS))

/**
 * Force a value into the range, or fall back to 1.
 *
 * `null`/`undefined`/`NaN` are not "small"; they are "no value", and 1 is the only defensible answer
 * because it is also what reset means. `Infinity` is a value and clamps like any other: a corrupt file
 * that says `1e999` meant "big".
 */
export const clampZoom = (value: number | null | undefined): number => {
  if (value === null || value === undefined) return 1
  if (Number.isNaN(value)) return 1
  return round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value)))
}

/**
 * The next level in one direction.
 *
 * At the ends this returns the boundary unchanged rather than wrapping or refusing: pressing zoom-in
 * at 400% should leave 400% on screen, not jump to the minimum and look like a bug.
 */
export const stepZoom = (current: number, direction: 1 | -1): number => {
  const from = clampZoom(current)
  const next = direction === 1 ? from * ZOOM_STEP : from / ZOOM_STEP
  return clampZoom(next)
}

/**
 * The key a zoom level is remembered under: scheme + host + port.
 *
 * Path is deliberately excluded - zooming a site and then following a link inside it should keep the
 * level, which is what every browser does. A `blob:`/`data:`/`aster:` URL has no meaningful host, so
 * it gets `null` and is simply not remembered; the alternative is one shared bucket for every internal
 * page, where zooming the history page would silently change the new-tab page too.
 *
 * `http` and `https` are kept apart even though they usually serve the same site: they are different
 * origins by every other rule in the browser, and treating them as one would be the surprising choice.
 */
export const zoomKey = (url: string): string | null => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.host === '') return null
  return parsed.protocol + '//' + parsed.host
}

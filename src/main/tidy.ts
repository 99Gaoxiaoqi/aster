/**
 * Tidying rules for tab titles, download filenames and stale tabs.
 *
 * P2 fixes the rules; P3 applies them. Nothing here touches a tab or a file, so every decision can be
 * tested without a window - which is the only way "this title gets shorter" can be checked at all.
 *
 * Three decisions worth writing down, because each has a plausible alternative:
 *
 *   Only a leading counter is a counter. `(3) 微信` is the unread badge every messaging site puts in
 *   front of the title; `GitHub - foo/bar: fix` and `example.com - 登录` are the page's own text and
 *   must survive untouched. A rule that strips "anything before the first space" or "anything after
 *   the first separator" would eat real titles, so this one matches a bracket at the very start and
 *   nothing else.
 *
 *   Invalid filename characters become spaces, not hyphens. `GitHub - foo/bar: fix` already contains
 *   hyphens; mapping `/` and `:` to `-` would produce `GitHub---foo-bar--fix` and the original
 *   structure would be unreadable. A space keeps the words apart and costs one native-looking
 *   separator instead of inventing a second meaning for one that is already in the text.
 *
 *   A timestamp in the future does not mean "very old". Clock changes, a restored session file and a
 *   timezone change all produce one, and the safe reading is "not idle" - closing a tab someone is
 *   looking at is not recoverable, leaving a stale tab open is.
 */

/** Titles longer than this are page titles, not titles plus chrome; only used to bound the fallback. */
const MAX_TITLE = 512

/** Filename budget. Windows allows 255 bytes for one component; 120 leaves room for "(3)" copies. */
const MAX_FILENAME = 120

/** A leading unread counter: `(3)`, `[3]`, `（3）`, with or without a space after it. */
const LEADING_COUNTER = /^[(（[【]\s*\d+\s*[)）\]】]\s*/u

/** Windows refuses these in a name, and a slash also means "a directory" to every other system. */
const INVALID_FILENAME = /[<>:"/\\|?*\u0000-\u001f]/g

/** Names Windows reserves for devices, with or without an extension. */
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()

/**
 * The title as it should appear in a tab strip.
 *
 * Never returns an empty string: the input `(3) ` is a real title whose only content is a badge, and
 * an empty tab label is worse than an untidied one, so the tidied form falls back to the original.
 */
export const tidyTitle = (title: string): string => {
  const original = collapse(title).slice(0, MAX_TITLE)
  if (original === '') return ''
  const stripped = collapse(original.replace(LEADING_COUNTER, ''))
  return stripped === '' ? original : stripped
}

/**
 * The name a downloaded file should be saved as.
 *
 * Applied to the stem and the extension together: an extension is just text after the last dot, and
 * splitting it out here would be a second rule that has to agree with this one.
 */
export const tidyFilename = (name: string): string => {
  const cleaned = collapse(name.replace(INVALID_FILENAME, ' '))
    // Windows silently drops trailing dots and spaces, so a name ending in either is a name that will
    // not round-trip: better to drop them here where it is visible.
    .replace(/[. ]+$/, '')
  if (cleaned === '') return 'download'
  // The stem is checked whether or not there is an extension: `NUL` and `NUL.txt` both open a device
  // on Windows, and requiring a dot here was a bug this test caught.
  const stem = cleaned.split('.')[0] ?? ''
  const withStem = RESERVED_NAME.test(stem) ? `_${cleaned}` : cleaned
  const capped = withStem.slice(0, MAX_FILENAME).replace(/[. ]+$/, '')
  return capped === '' ? 'download' : capped
}

/**
 * Whether a tab that was last active at `lastActiveAt` should be closed at `now`.
 *
 * `afterMinutes <= 0` means the setting is off, and off is not "close immediately".
 */
export const shouldClean = (lastActiveAt: number, now: number, afterMinutes: number): boolean => {
  if (!Number.isFinite(afterMinutes) || afterMinutes <= 0) return false
  if (!Number.isFinite(lastActiveAt) || !Number.isFinite(now)) return false
  if (lastActiveAt > now) return false
  return now - lastActiveAt >= afterMinutes * 60_000
}

/**
 * Clearing what a browser accumulates.
 *
 * The interesting part is not the deleting; it is the promise. "Clear my data" is the one button where
 * a browser can lose something the person did not know it had, so three rules govern this file:
 *
 *   Every kind is separate and named. There is no "clear everything" checkbox: cookies are what keeps
 *   you signed in, history is what the address bar suggests from, and the cache is only speed. A single
 *   checkbox would make the hardest-to-replace of the three the price of getting rid of the cheapest.
 *
 *   The counts are read before the button, not after. What is shown is what exists right now (entries,
 *   files, bytes), so "0 条" means there was nothing to lose and not "we cleared nothing".
 *
 *   Nothing is deleted that was not in the selection. The selection is sanitized here, and the caller
 *   acts on the sanitized value, so a checkbox that arrives misspelled cannot quietly become "all".
 */

export type ClearKind = 'history' | 'activity' | 'cookies' | 'cache'

export const CLEAR_KINDS: readonly ClearKind[] = ['history', 'activity', 'cookies', 'cache']

/** A count per kind, as the settings page shows it. */
export type ClearCounts = Record<ClearKind, number>

/**
 * The selection, without anything unrecognised.
 *
 * Duplicates collapse, order is the canonical one, and an unknown word is reported rather than
 * dropped silently: a request to clear `cookie` that results in clearing nothing looks exactly like a
 * browser that had nothing to clear.
 */
export const sanitizeSelection = (input: unknown): { kinds: ClearKind[]; unknown: string[] } => {
  const kinds: ClearKind[] = []
  const unknown: string[] = []
  if (!Array.isArray(input)) return { kinds, unknown }

  for (const entry of input) {
    if (typeof entry !== 'string') {
      unknown.push(String(entry))
      continue
    }
    if (!(CLEAR_KINDS as readonly string[]).includes(entry)) {
      unknown.push(entry)
      continue
    }
    const kind = entry as ClearKind
    if (!kinds.includes(kind)) kinds.push(kind)
  }

  // Canonical order, so the confirmation text does not depend on click order.
  return { kinds: CLEAR_KINDS.filter((kind) => kinds.includes(kind)), unknown: [...new Set(unknown)] }
}

/**
 * The sentence shown before anything is deleted, including "nothing is selected".
 *
 * It takes `label` and `empty` rather than holding the words itself: this file is shared with the main process,
 * which has no business knowing which language the person in front of the window reads. The caller supplies the
 * copy; the shape of the sentence stays here, where it is tested.
 */
export const summarize = (
  kinds: readonly ClearKind[],
  counts: ClearCounts,
  label: (kind: ClearKind) => string,
  empty: string
): string => {
  if (kinds.length === 0) return empty
  const lines = kinds.map((kind) => {
    const count = counts[kind] ?? 0
    // Megabytes for the cache, rows for everything else: the unit is part of the sentence, so it is supplied.
    return label(kind).replace('{count}', String(count))
  })
  return lines.join('; ')
}

/** Bytes to a whole number of megabytes, so a cache reading is one number and not `12345678`. */
export const megabytes = (bytes: number): number => {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.max(1, Math.round(bytes / (1024 * 1024)))
}

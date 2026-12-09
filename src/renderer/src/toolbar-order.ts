/**
 * Ordering rules for the sidebar toolbar, kept separate from the component so they can be exercised
 * without a window, a bridge, or React.
 *
 * The toolbar holds *action ids*, not button definitions: what can be pinned is whatever exists in
 * `ACTIONS`, so there is no second list of buttons to keep in step with the first. That choice puts
 * all the interesting decisions here - what happens to an id that no longer exists, a duplicate, a
 * list longer than the bar can show - and those are exactly the cases a UI review never reaches.
 */

import { TOOLBAR_LIMIT } from '../../shared/toolbar'

/**
 * How many buttons the bar can hold. Re-exported rather than declared here: the store in main refuses a
 * list past the same limit, and two constants would let the two halves disagree about "full".
 */
export { TOOLBAR_LIMIT }

/**
 * Coerce a stored list into something renderable.
 *
 * Unknown ids are dropped rather than kept: an action that has been renamed or removed would
 * otherwise leave a button on the bar that looks live and does nothing when pressed - the same
 * shape as a registration that claims something is handled when it is not.
 *
 * Duplicates collapse to their first position, so a corrupted file cannot render the same button
 * twice and make "which one did I press" ambiguous.
 */
export const normalizeToolbarIds = (ids: readonly string[], known: ReadonlySet<string>): string[] => {
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of ids) {
    if (!known.has(id) || seen.has(id)) continue
    seen.add(id)
    result.push(id)
    if (result.length === TOOLBAR_LIMIT) break
  }
  return result
}

/** Move one entry to a new index, clamped, without mutating the input. */
export const moveToolbarId = (ids: readonly string[], from: number, to: number): string[] => {
  if (from < 0 || from >= ids.length) return [...ids]
  const target = Math.max(0, Math.min(ids.length - 1, to))
  const next = [...ids]
  const moved = next.splice(from, 1)[0]
  if (moved === undefined) return next
  next.splice(target, 0, moved)
  return next
}

/** Add an id at the end if it is known and not already there; otherwise return the list unchanged. */
export const addToolbarId = (ids: readonly string[], id: string, known: ReadonlySet<string>): string[] => {
  if (!known.has(id) || ids.includes(id) || ids.length >= TOOLBAR_LIMIT) return [...ids]
  return [...ids, id]
}

/** Remove an id; a list that does not contain it comes back unchanged. */
export const removeToolbarId = (ids: readonly string[], id: string): string[] => ids.filter((entry) => entry !== id)

/**
 * Drop the ids that already sit at the front of the bar.
 *
 * Those two buttons are not pins - they are on the bar for everyone, in a fixed order - so an id for one
 * of them in the pinned list is either a stale profile (the history button used to be a default pin) or a
 * pin the "+" menu should never have offered. Either way it renders a second copy of a button that is
 * already there, which is how "one action, one button" would quietly become two buttons.
 */
export const withoutFixedIds = (ids: readonly string[], fixed: ReadonlySet<string>): string[] =>
  ids.filter((id) => !fixed.has(id))

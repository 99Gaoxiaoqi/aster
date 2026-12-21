/**
 * Gives back the previous object for every message whose content did not change.
 *
 * Every agent snapshot comes across IPC as a structured clone, so a message nobody touched still arrives
 * as a fresh object. `memo` compares props by identity: without this step every historical bubble would
 * miss its memo on each 33 ms streaming update and rerun Markdown. Content equality is decided here once
 * per snapshot, and the renders after it can skip on reference identity alone.
 */

/** Structural equality for message payloads (plain JSON-like values, nested objects and arrays). */
export const sameContent = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let index = 0; index < a.length; index += 1) {
      if (!sameContent(a[index], b[index])) return false
    }
    return true
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false
    if (!sameContent(left[key], right[key])) return false
  }
  return true
}

/**
 * Returns `next` with each message replaced by its previous object when the two say the same thing.
 * A message whose content changed (the one being streamed) keeps the new object, so its memo re-renders.
 */
export const stabilizeMessages = <T extends { id: string }>(previous: readonly T[], next: readonly T[]): readonly T[] => {
  if (previous.length === 0) return next
  const byId = new Map(previous.map((message) => [message.id, message]))
  return next.map((message) => {
    const old = byId.get(message.id)
    return old !== undefined && sameContent(old, message) ? old : message
  })
}

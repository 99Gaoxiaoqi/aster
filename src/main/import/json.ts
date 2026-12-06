/**
 * The one object guard the import modules share.
 *
 * Values read from another browser's files are `unknown` until proven otherwise. A guard is cheap and
 * keeps the proof where it is used; duplicating it per module is what makes three slightly different
 * definitions drift. Fields are still narrowed at their use - this proves an object, not its shape.
 */
export const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Parsed JSON, or null when the text is missing or not JSON. Callers narrow what they need. */
export const readJsonText = (text: string | null): unknown => {
  if (text === null) return null
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown
  } catch {
    return null
  }
}

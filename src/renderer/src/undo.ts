/**
 * Run one undo attempt and report failure in the interface.
 *
 * The bug this replaces: `run: async () => { await … }` discarded the answer (or a rejected promise),
 * the toast had already dismissed itself, and pressing Undo could do nothing with no message. One
 * helper for both lists and bookmarks keeps "failed means visible" from being re-implemented per call.
 */
export const undoOrReport = async (
  attempt: () => Promise<boolean>,
  report: () => void
): Promise<void> => {
  let ok = false
  try {
    ok = await attempt()
  } catch {
    ok = false
  }
  if (!ok) report()
}

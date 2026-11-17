/**
 * What the find bar's counter should say, decided without React.
 *
 * It lives in its own file for a boring reason with a real consequence: the test project compiles `.ts`
 * but not `.tsx` (no `--jsx`), so a helper exported from the component cannot be imported by a test. The
 * first attempt to fix the shape-assertion problem by pulling the logic out of the markup failed to
 * compile for exactly that reason - which is the good kind of failure, but it is still a detour.
 *
 * The behaviour it encodes:
 *
 *   null   → the probe has not run yet. Saying "not wired" here would be a claim about a question that was
 *            never asked, and it would flash on every open.
 *   false  → a probe ran and nothing is listening.
 *   true   → a probe ran; the count is either zero or a fraction.
 */
export type FindBarStatus = 'probing' | 'not-wired' | 'none' | 'count'

export const findBarStatus = (
  wired: boolean | null,
  result: { current: number; total: number }
): FindBarStatus => {
  if (wired === null) return 'probing'
  if (wired === false) return 'not-wired'
  return result.total === 0 ? 'none' : 'count'
}

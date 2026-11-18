/**
 * The tab a tool call is aimed at, if it names one.
 *
 * Tools take the tab as `id` today. This reads rather than assumes: a call with no tab (a search, a settings
 * read) is answered by the browser as a whole and cannot move a tab's state, so it answers null instead of
 * guessing - and a guess here would be invisible, because the call itself would still succeed.
 *
 * It lives in its own file with no Electron import so the rule can be run without a window: the rule is the
 * whole input to a per-tab state, and it is the one question whose wrong answer only shows up in the panel.
 */
export function tabIdOf(params: unknown): number | null {
  if (typeof params !== 'object' || params === null) return null
  const id = (params as { id?: unknown }).id
  return typeof id === 'number' && Number.isInteger(id) ? id : null
}
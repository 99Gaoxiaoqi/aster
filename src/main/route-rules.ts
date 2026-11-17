/**
 * What a route rule must be before it is allowed into the settings file.
 *
 * Why this exists at all: the channel that adds a rule used to write whatever object it was handed,
 * straight into `settings.json`. A pattern that is not a valid regular expression, or a `rewrite` with no
 * target, then sat in the file doing nothing - and a rule that silently does nothing looks exactly like a
 * rule that never matched. The person who typed it gets no error at the moment they can still fix it.
 *
 * The rules here are deliberately narrow, and each refusal says what is wrong in the same words a person
 * would use. The renderer already parses its own text before sending, so this is the second line rather
 * than the first - but a second line is the point: the first one is a UI, and a UI can be bypassed by a
 * future caller that was written after everybody forgot why the first line existed.
 *
 * `addRoute` is a pure function over the current list so the accept/refuse decision can be tested without
 * Electron, a window or a settings file.
 */

export interface RouteRule {
  readonly pattern: string
  readonly kind: 'external' | 'rewrite'
  readonly target?: string
}

/** The shape the bridge hands over: whatever arrived, before anything is believed about it. */
export interface RouteRuleInput {
  readonly pattern?: unknown
  readonly kind?: unknown
  readonly target?: unknown
}

export type RouteAddResult =
  | { readonly ok: true; readonly routes: readonly RouteRule[] }
  | { readonly ok: false; readonly invalid: string }

/**
 * Accept a rule or explain why not.
 *
 * A pattern is checked by compiling it, not by looking at it: the only question that matters is whether
 * `new RegExp(pattern)` answers, and no amount of reading tells you that. Whitespace inside a pattern is
 * allowed - `https?://a b` is a strange pattern, not an impossible one, and refusing it would be this
 * function inventing a rule the browser does not have.
 */
export const validateRouteRule = (input: RouteRuleInput): { rule: RouteRule } | { invalid: string } => {
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : ''
  if (pattern === '') return { invalid: '左边（匹配规则）不能为空' }
  try {
    void new RegExp(pattern)
  } catch (error) {
    // The engine's own words, because they name the character that is wrong.
    return { invalid: `匹配规则不是合法的正则：${error instanceof Error ? error.message : String(error)}` }
  }

  if (input.kind !== 'external' && input.kind !== 'rewrite') {
    return { invalid: `右边的动作只能是 external 或 rewrite，收到 ${JSON.stringify(input.kind)}` }
  }

  if (input.kind === 'external') {
    // A target on an `external` rule is not an error worth refusing: the rule does not read it, and
    // dropping it here means the stored rule says exactly what it does.
    return { rule: { pattern, kind: 'external' } }
  }

  const target = typeof input.target === 'string' ? input.target.trim() : ''
  if (target === '') return { invalid: 'rewrite 后面要跟目标地址' }
  return { rule: { pattern, kind: 'rewrite', target } }
}

/**
 * Add a rule to the end of a list, or refuse and change nothing.
 *
 * New rules go last because the first match wins: an older rule keeps winning where it already did, so
 * adding a rule can never silently change how an existing page is routed.
 *
 * A duplicate pattern is refused rather than appended, because two rules with the same pattern is a list
 * whose second entry can never be reached - the kind of state that reads as "my new rule is ignored".
 */
export const addRoute = (current: readonly RouteRule[], input: RouteRuleInput): RouteAddResult => {
  const verdict = validateRouteRule(input)
  if ('invalid' in verdict) return { ok: false, invalid: verdict.invalid }
  if (current.some((rule) => rule.pattern === verdict.rule.pattern)) {
    return { ok: false, invalid: `已经有一条匹配规则相同的路由：${verdict.rule.pattern}` }
  }
  return { ok: true, routes: [...current, verdict.rule] }
}

// Link routes: which urls this browser hands to something other than the page view.
//
// A route is a regular expression and a target. Two kinds earn their keep today:
//
//   external  the url belongs to another application; the system browser should open it
//   rewrite   the url belongs to a different host than the one in the address bar
//
// The module is pure on purpose: it takes a url and a list of rules and says what should happen.
// Whoever owns the tab decides what to do with the answer, so this can be tested without Electron
// and so "no rules" can be proved to be "no change" rather than asserted.

export type RouteKind = 'external' | 'rewrite';

export interface RouteRule {
  /** What the person wrote, kept for display and for the error that points at it. */
  readonly pattern: string;
  readonly kind: RouteKind;
  /** Only meaningful for `rewrite`: the replacement, using `$1`.. for capture groups. */
  readonly target?: string;
}

export interface CompiledRule {
  readonly pattern: string;
  readonly kind: RouteKind;
  readonly target: string;
  readonly regex: RegExp;
}

export interface InvalidRule {
  readonly pattern: string;
  readonly reason: string;
}

export interface CompiledRoutes {
  readonly rules: CompiledRule[];
  readonly invalid: InvalidRule[];
}

export type RouteDecision =
  | { readonly action: 'leave'; readonly url: string }
  | { readonly action: 'external'; readonly url: string; readonly pattern: string }
  | { readonly action: 'rewrite'; readonly url: string; readonly pattern: string };

/**
 * Only http(s) urls can be routed.
 *
 * `aster://` is the app's own surface: a rule that rewrote it could put the settings page into the
 * system browser, or point a tab at a page that no longer exists. Internal urls are refused here,
 * once, rather than in every caller.
 */
const isRoutable = (url: string): boolean => /^https?:\/\//i.test(url);

/**
 * A rule is matched on every navigation, on the thread that paints the window. A pattern long enough to
 * backtrack badly would freeze the interface with no error to show for it, so the length is bounded
 * here rather than discovered later by a user who pasted a minified expression.
 */
const MAX_PATTERN_LENGTH = 500;

/**
 * Compiles the rules a person typed into the form the matcher needs, keeping every rule that could
 * not be compiled.
 *
 * An invalid pattern is reported rather than dropped: a rule that silently stops working looks
 * exactly like a rule that never matched, and the person who typed it deserves to be told which.
 */
export const compileRoutes = (rules: readonly RouteRule[]): CompiledRoutes => {
  const compiled: CompiledRule[] = [];
  const invalid: InvalidRule[] = [];

  for (const rule of rules) {
    const pattern = rule.pattern.trim();
    if (pattern === '') {
      invalid.push({ pattern: rule.pattern, reason: 'the pattern is empty' });
      continue;
    }
    if (pattern.length > MAX_PATTERN_LENGTH) {
      invalid.push({ pattern, reason: `the pattern is longer than ${MAX_PATTERN_LENGTH} characters` });
      continue;
    }

    let regex: RegExp;
    try {
      regex = new RegExp(pattern, 'i');
    } catch (error) {
      invalid.push({ pattern, reason: `not a usable regular expression: ${(error as Error).message}` });
      continue;
    }

    if (rule.kind === 'rewrite') {
      const target = (rule.target ?? '').trim();
      if (target === '') {
        invalid.push({ pattern, reason: 'a rewrite needs a target' });
        continue;
      }
      if (!isRoutable(target.replace(/\$\d/g, 'x'))) {
        invalid.push({ pattern, reason: 'the rewrite target must be an http(s) url' });
        continue;
      }
      compiled.push({ pattern, kind: 'rewrite', target, regex });
      continue;
    }

    compiled.push({ pattern, kind: 'external', target: '', regex });
  }

  return { rules: compiled, invalid };
};

/**
 * What should happen to this url.
 *
 * The first matching rule wins, and the order is the order the person arranged: two rules that both
 * match is a mistake in the list, not a tie to be broken by specificity, which nobody can predict
 * from the outside. A rewritten url is **not** matched again - one url, one decision - so a pair of
 * rules pointing at each other cannot spin.
 */
export const resolveRoute = (url: string, routes: CompiledRoutes): RouteDecision => {
  if (!isRoutable(url)) return { action: 'leave', url };

  for (const rule of routes.rules) {
    // `lastIndex` is stateful on a /g regex; these are compiled without it, and resetting makes
    // that true even if someone changes the flags later.
    rule.regex.lastIndex = 0;
    if (!rule.regex.test(url)) continue;

    if (rule.kind === 'external') return { action: 'external', url, pattern: rule.pattern };

    rule.regex.lastIndex = 0;
    const rewritten = url.replace(rule.regex, rule.target);
    // A rewrite that produces something unroutable would hand the page view a url it cannot load.
    if (!isRoutable(rewritten)) return { action: 'leave', url };
    return { action: 'rewrite', url: rewritten, pattern: rule.pattern };
  }

  return { action: 'leave', url };
};

/** Whether a decision changes anything. `leave` is the answer for an unconfigured browser. */
export const changesNothing = (decision: RouteDecision): boolean => decision.action === 'leave';

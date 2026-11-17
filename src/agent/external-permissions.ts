/**
 * What an outside client (Claude Code, Cursor, a script) is allowed to do to these tabs, decided in one
 * place so that the decision can be tested instead of described.
 *
 * The spike in `scripts/external-agent-spike.mjs` proved the transport: an MCP handshake, a tool list and
 * tool calls all work over stdio. That answers "can an outside client reach us". It does not answer
 * "should this particular call happen", and the gap between those two questions is the whole of this
 * module. A transport that works and a permission model that does not is the worst combination available:
 * it fails silently and it fails in the direction that lets someone else drive the browser.
 *
 * Five rules, and each one exists because of a specific way this goes wrong:
 *
 *   ① ownership      A tab the outside client opens belongs to it (`owner: 'external'`), and it is a
 *                    third kind next to the user's tabs and the built-in agent's - not a flavour of
 *                    agent. The user has to be able to tell, at a glance, that this tab is driven from
 *                    outside the app.
 *   ② read by default Read-only tools are the ones that get granted without asking. Everything that
 *                    writes is refused until a person grants it. Not "warned about" - refused.
 *   ③ by origin      A grant names one origin, not "the web". `https://example.com` is not
 *                    `https://example.com.evil.tld`, is not `http://example.com`, and does not cover a
 *                    different port. A grant whose match is a prefix or a substring is not a grant.
 *   ④ dies with the  Grants live in the session object and nowhere else. There is deliberately no
 *      session        serializer in this file: a grant that can be written down is a grant that outlives
 *                    the session that justified it.
 *   ⑤ refusal is     A refusal is a value the caller has to handle, carrying the sentence a person would
 *      audible        need to fix it. "Returned success without doing it" is the failure shape this
 *                    whole codebase keeps finding, so a denial is never an empty result.
 *
 * Failing closed is load-bearing, not stylistic: a tool with no entry in `TIERS` is refused, so a tool
 * added to the server later is denied until somebody classifies it here. The alternative default -
 * unknown means allowed - turns every future tool into an unreviewed permission.
 */

/** What a call costs. There is no third tier on purpose: "maybe writes" would have to be treated as write. */
export type ToolTier = 'read' | 'write';

/**
 * Who a tab belongs to.
 *
 * `external` is a peer of the other two rather than a subtype of `agent`, because the two need different
 * answers to "may this act on the user's tab" and different words in the tab strip.
 */
export type TabOwner = 'user' | 'agent' | 'external';

/**
 * Every way a call can be refused, as a value.
 *
 * These are separate codes rather than one `denied` because the caller's next move differs: an
 * `origin-not-granted` is fixed by granting, a `not-your-tab` is not fixed by anything the outside client
 * can do, and `unknown-tool` means the server's tool list and this table disagree.
 */
export type DenialCode =
  | 'session-ended'
  | 'unknown-tool'
  | 'scheme-not-allowed'
  | 'origin-unparsable'
  | 'origin-not-granted'
  | 'not-your-tab'
  | 'user-tab-not-granted'
  | 'unknown-tab';

/**
 * The classification of every tool the outside client may call, and the reason `unknown-tool` is a denial
 * rather than an allow.
 *
 * `click` and `type_text` have no URL of their own: they act on a tab, so their origin is the tab's.
 * `navigate_tab` carries one, and that is the origin checked - a grant for where a tab is now says nothing
 * about where it is being sent.
 */
const TIERS: Record<string, ToolTier> = {
  list_tabs: 'read',
  read_tab: 'read',
  screenshot_tab: 'read',
  navigate_tab: 'write',
  click: 'write',
  type_text: 'write',
};

export interface Grant {
  readonly tier: ToolTier;
  /** A normalized origin (`https://example.com`), or a wildcard for subdomains (`https://*.example.com`). */
  readonly origin: string;
}

export interface ExternalSession {
  readonly id: string;
  readonly grants: readonly Grant[];
  readonly ended: boolean;
}

export interface TabRef {
  readonly id: string;
  readonly owner: TabOwner;
  readonly url: string;
  /**
   * Active within its own group: the window for the user's tabs, the client's own set for external ones.
   * Two tabs can be active at once for that reason, one per group.
   */
  readonly active?: boolean;
}

export interface CallRequest {
  readonly tool: string;
  /** The destination, for tools that have one. */
  readonly url?: string;
  /** The tab being acted on; omitted means the active tab. */
  readonly tabId?: string;
}

export type Decision =
  | { readonly allowed: true; readonly tool: string; readonly tier: ToolTier; readonly origin: string | null }
  | {
      readonly allowed: false;
      readonly tool: string;
      readonly code: DenialCode;
      /** The sentence a person reads. It names the tool, the origin, and the way out. */
      readonly reason: string;
      /** What would lift this refusal, or `null` when nothing the caller can do would. */
      readonly grant: Grant | null;
    };

/**
 * The origin of a URL, or `null` when it is not something an outside client may be pointed at.
 *
 * `null` covers more than a malformed string, and each case is a real escape: `file://` reads the disk,
 * `aster://` reaches app-internal pages, `javascript:` and `data:` are code wearing a URL's clothes.
 * Returning `null` for all of them means the caller cannot accidentally treat "unparsable" as "no origin
 * to check" and let it through.
 *
 * The URL parser already drops a default port, so `https://example.com:443` and `https://example.com`
 * normalize to the same origin - which is correct - while `:8443` stays distinct, which is also correct.
 */
export const normalizeOrigin = (url: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== 'http:' && scheme !== 'https:') return null;
  if (parsed.hostname === '') return null;
  const port = parsed.port === '' ? '' : ':' + parsed.port;
  return scheme + '//' + parsed.hostname.toLowerCase() + port;
};

/** A grant fits an origin when it is that exact origin, or a `*` wildcard that covers one more label. */
export const grantCovers = (grant: Grant, origin: string): boolean => {
  if (grant.origin === origin) return true;

  const marker = '://*.';
  const at = grant.origin.indexOf(marker);
  if (at === -1) return false;

  const scheme = grant.origin.slice(0, at);
  const base = grant.origin.slice(at + marker.length);
  // A wildcard with a port or a path is ambiguous enough that refusing it is the only safe reading:
  // `https://*.example.com:8443` could be argued to mean every host on every port.
  if (base === '' || base.includes(':') || base.includes('/')) return false;

  const prefix = scheme + '://';
  if (!origin.startsWith(prefix)) return false;

  const rest = origin.slice(prefix.length);
  const suffix = '.' + base;
  if (!rest.endsWith(suffix)) return false;

  const label = rest.slice(0, rest.length - suffix.length);
  // The dot in the suffix is what keeps `example.com.evil.tld` from matching `*.example.com`; requiring a
  // non-empty label with no port is what keeps `example.com:8443` and the bare `example.com` from matching.
  return label !== '' && !label.includes(':');
};

/**
 * A new session, with no grants at all.
 *
 * No grants rather than read grants, because read is decided per tab below: reading a tab the client itself
 * opened asks nothing of the user, and reading the user's logged-in tab asks for an explicit read grant.
 * The default is not "read is allowed", it is "reading your own is allowed" - a distinction that only
 * shows up in the refusal sentence, which is where it matters.
 */
export const openSession = (id: string): ExternalSession => ({ id, grants: [], ended: false });

/**
 * Grant one tier for one origin.
 *
 * Refusals here are values too, and for the same reason: a person clicks "allow", the app calls this, and
 * the app has to be able to say "that origin cannot be granted" instead of appearing to have stored it.
 * Nothing outside http(s) is grantable, so a `file://` grant cannot exist to be checked later.
 */
export const grantOrigin = (
  session: ExternalSession,
  tier: ToolTier,
  origin: string,
): { readonly session: ExternalSession; readonly accepted: boolean; readonly reason: string } => {
  if (session.ended) {
    return { session, accepted: false, reason: 'this session has ended; open a new one before granting anything' };
  }

  const wildcard = /^[a-z]+:\/\/\*\.[^/:]+$/.test(origin);
  const normalized = wildcard ? origin.toLowerCase() : normalizeOrigin(origin);
  if (normalized === null) {
    return {
      session,
      accepted: false,
      reason:
        'refused to grant "' +
        origin +
        '": only http and https origins can be granted, and this is not one. A grant for anything else would let the client read the disk or run code.',
    };
  }

  const already = session.grants.some((entry) => entry.tier === tier && entry.origin === normalized);
  if (already) return { session, accepted: true, reason: 'already granted for ' + tier };

  return {
    session: { ...session, grants: [...session.grants, { tier, origin: normalized }] },
    accepted: true,
    reason: 'granted ' + tier + ' for ' + normalized,
  };
};

/**
 * End the session: every grant goes, and a call on the ended object stays refused.
 *
 * The grants are dropped rather than kept behind a flag, so that "expired" is not a state anything can
 * read past - holding the object is not a way back in.
 */
export const endSession = (session: ExternalSession): ExternalSession => ({ id: session.id, grants: [], ended: true });

const denial = (tool: string, code: DenialCode, reason: string, grant: Grant | null = null): Decision => ({
  allowed: false,
  tool,
  code,
  reason,
  grant,
});

/** Tools that act on no tab at all. Listing what is open is not reading any one page. */
const TOUCHES_NO_TAB = new Set(['list_tabs']);

/**
 * Decide one call.
 *
 * Order matters and is deliberate: session, then the tool's existence, then the tab's ownership, then the
 * origin. Ownership is checked before the grant so that a grant can never be the thing that lets an outside
 * client act on the user's own tab - if that ever becomes a feature, it has to be a take-over, not a grant.
 */
export const decide = (session: ExternalSession, request: CallRequest, tabs: readonly TabRef[]): Decision => {
  if (session.ended) {
    return denial(
      request.tool,
      'session-ended',
      request.tool + ' was refused: this session has ended, and its grants ended with it. A new session starts read-only.',
    );
  }

  const tier = TIERS[request.tool];
  if (tier === undefined) {
    return denial(
      request.tool,
      'unknown-tool',
      'there is no tool called "' +
        request.tool +
        '" that this session may call. A tool that is added to the server is refused until it is classified in TIERS - the default is closed.',
    );
  }

  // No tabId means the client's own active tab, not the window's: the window's active tab is usually the
  // page the person is reading, so resolving to it would make the ordinary case "the outside client acts on
  // the tab the user is looking at", silently, with nobody having named that tab.
  const tab = TOUCHES_NO_TAB.has(request.tool)
    ? undefined
    : request.tabId === undefined
      ? tabs.find((entry) => entry.owner === 'external' && entry.active === true)
      : tabs.find((entry) => entry.id === request.tabId);

  if (request.tabId !== undefined && tab === undefined) {
    return denial(
      request.tool,
      'unknown-tab',
      request.tool + ' was refused: there is no tab "' + request.tabId + '". Nothing was done.',
    );
  }

  // Nothing named and nothing of its own: refusing beats picking the tab the user is reading.
  if (request.tabId === undefined && tab === undefined && !TOUCHES_NO_TAB.has(request.tool)) {
    return denial(
      request.tool,
      'unknown-tab',
      request.tool +
        ' was refused: this session has no active tab of its own, and it will not fall back to a tab the user is looking at. Open one, or name one from list_tabs.',
    );
  }

  // ---- ownership before origin
  if (tab !== undefined && tab.owner === 'user' && tier === 'write') {
    return denial(
      request.tool,
      'not-your-tab',
      request.tool +
        ' was refused: tab "' +
        tab.id +
        '" belongs to the user. An outside client may not act on the user\'s own tab, and no grant lifts this - only the user handing the tab over does.',
    );
  }

  // ---- which origin is this call about
  let origin: string | null = null;
  if (request.url !== undefined) {
    origin = normalizeOrigin(request.url);
    if (origin === null) {
      const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(request.url)?.[1]?.toLowerCase() ?? 'unparsable';
      return denial(
        request.tool,
        'scheme-not-allowed',
        request.tool +
          ' was refused: "' +
          scheme +
          '" is not http or https. Only web origins can be driven from outside; anything else reaches the disk or the app itself.',
      );
    }
  } else if (tab !== undefined) {
    origin = normalizeOrigin(tab.url);
  }

  const coverage = origin === null ? [] : session.grants.filter((entry) => entry.tier === tier && grantCovers(entry, origin));

  if (tier === 'write') {
    if (origin === null) {
      return denial(
        request.tool,
        'origin-unparsable',
        request.tool + ' was refused: the target tab has no web origin, so there is nothing a grant could cover.',
      );
    }
    if (coverage.length === 0) {
      return denial(
        request.tool,
        'origin-not-granted',
        request.tool +
          ' was refused: this session has no ' +
          tier +
          ' grant for ' +
          origin +
          '. A person can grant it in Aster; the client cannot grant it to itself.',
        { tier, origin },
      );
    }
    return { allowed: true, tool: request.tool, tier, origin };
  }

  // ---- read: the client's own tabs freely, the user's tabs only with an explicit read grant
  if (tab !== undefined && tab.owner === 'user') {
    if (coverage.length === 0) {
      return denial(
        request.tool,
        'user-tab-not-granted',
        request.tool +
          ' was refused: tab "' +
          tab.id +
          '" belongs to the user and may hold a signed-in session. Reading it needs a read grant for ' +
          (origin ?? 'its origin') +
          '.',
        origin === null ? null : { tier, origin },
      );
    }
  }

  return { allowed: true, tool: request.tool, tier, origin };
};

/**
 * A one-line summary of what a session currently holds, for the report and for the app's own status line.
 *
 * A permission model whose state cannot be stated in a sentence is a permission model nobody checks.
 */
export const describeSession = (session: ExternalSession): string => {
  if (session.ended) return 'session ' + session.id + ': ended, no grants';
  if (session.grants.length === 0) return 'session ' + session.id + ': read-only, no explicit grants';
  const parts = session.grants.map((entry) => entry.tier + ' ' + entry.origin).sort();
  return 'session ' + session.id + ': ' + parts.join(', ');
};

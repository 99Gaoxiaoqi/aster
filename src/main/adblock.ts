/**
 * The ad-blocker's engine: text rules in, block/allow decisions out.
 *
 * Four decisions are load-bearing and each one is a thing a real blocker got wrong before:
 *
 *   **Allow beats block, always.** A user who adds `@@||example.com^` is not voting; they are telling the
 *   program to stop. The exception wins over every block rule regardless of order, because "later rule
 *   wins" makes the answer depend on which list was pasted first - the one thing nobody can see.
 *
 *   **A main frame is never blocked.** Blocking a top-level document yields a blank window with no error,
 *   and the user's conclusion is that the browser is broken, not that the ad was. The main frame is
 *   excluded by construction, not by convention.
 *
 *   **Only http and https are ever considered.** `aster:`, `data:`, `about:` and `file:` are the app's own
 *   surfaces. A rule that could block them is a rule that can delete the UI, and no ad is served from
 *   `aster://newtab`.
 *
 *   **Fail open.** An unparsable rule is reported, not thrown. A resource type we do not understand is
 *   not blocked. The cost of a miss is one ad; the cost of a false block is a missing feature.
 *
 * The matching subset is deliberately small - `||host^`, `*` wildcards, plain substrings, `@@` exceptions.
 * Full ABP compatibility means a regex engine on every request and a rule language nobody in this repo can
 * audit, and neither is worth it for the shapes that actually appear in the lists we would ship.
 */

export type ResourceType = 'document' | 'subdocument' | 'script' | 'image' | 'stylesheet' | 'font' | 'media' | 'xhr' | 'other'

export interface RuleRequest {
  url: string
  resourceType: ResourceType
  /** True when the request's host equals the page's host. Some rules only apply cross-site. */
  firstParty: boolean
}

export interface CompiledRule {
  /** The rule as the user wrote it, so a report can name it. */
  source: string
  /** An `@@` rule: when it matches, the request is allowed even if a block rule also matches. */
  allow: boolean
  /** `null` for a plain substring rule, otherwise a host suffix that must cover the request's host. */
  host: string | null
  /** Path-and-query pattern: `*` is a wildcard, every other character is literal. */
  path: string
  /** Resource types the rule is limited to; empty means all of them. */
  types: ResourceType[]
  /** `$third-party` - applies only when the request crosses sites. */
  thirdPartyOnly: boolean
  /** `$first-party`. */
  firstPartyOnly: boolean
}

export interface InvalidRule {
  source: string
  reason: string
}

export interface CompileResult {
  rules: CompiledRule[]
  invalid: InvalidRule[]
}

const TYPES: readonly ResourceType[] = ['document', 'subdocument', 'script', 'image', 'stylesheet', 'font', 'media', 'xhr', 'other']

const isType = (value: string): value is ResourceType => (TYPES as readonly string[]).includes(value)

/** Blocking a document is blocking the page. See the header. */
const BLOCKABLE: readonly ResourceType[] = TYPES.filter((type) => type !== 'document')

const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url)

/**
 * Compile the text form of a rule list.
 *
 * Invalid rules come back with the reason they were dropped: a filter list that silently loses half its
 * lines looks exactly like a filter list that works.
 */
export function compileRules(text: string): CompileResult {
  const rules: CompiledRule[] = []
  const invalid: InvalidRule[] = []

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('!') || line.startsWith('[')) continue

    // Cosmetic filters (##, #@#, #?#) choose an element on the page. This matcher has no page, so a rule
    // that claims to is refused: accepting it would put a line in the list that can never fire.
    if (line.includes('##') || line.includes('#@#') || line.includes('#?#')) {
      invalid.push({ source: line, reason: 'cosmetic filter (# #): this matcher only sees requests, not the DOM' })
      continue
    }

    let body = line
    let allow = false
    if (body.startsWith('@@')) {
      allow = true
      body = body.slice(2)
    }

    // Options are the last `$` segment - the pattern itself never contains one after decoding a real URL,
    // and a `$` inside a pattern would have to be escaped to be meaningful.
    const dollar = body.lastIndexOf('$')
    const options = dollar === -1 ? '' : body.slice(dollar + 1)
    if (dollar !== -1) body = body.slice(0, dollar)

    const types: ResourceType[] = []
    let thirdPartyOnly = false
    let firstPartyOnly = false
    let unsupported: string | null = null

    for (const option of options.split(',').filter((entry) => entry !== '')) {
      const name = option.replace(/^~/, '')
      if (option.startsWith('~')) {
        // Negated options invert the rule's meaning in ways this matcher cannot express honestly.
        unsupported = option
        break
      }
      if (name === 'third-party') thirdPartyOnly = true;
      else if (name === 'first-party') firstPartyOnly = true;
      else if (isType(name)) types.push(name);
      else {
        unsupported = option
        break
      }
    }

    if (unsupported !== null) {
      invalid.push({ source: line, reason: 'unsupported option ' + unsupported + '; blocking it would be a guess' })
      continue
    }
    if (thirdPartyOnly && firstPartyOnly) {
      invalid.push({ source: line, reason: 'both $third-party and $first-party: matches nothing' })
      continue
    }

    let host: string | null = null
    let path = body
    if (body.startsWith('||')) {
      const anchor = body.slice(2)
      const cut = anchor.search(/[\^/*]/)
      const hostPart = cut === -1 ? anchor : anchor.slice(0, cut)
      if (hostPart === '') {
        invalid.push({ source: line, reason: '|| with no host' })
        continue
      }
      host = hostPart.toLowerCase()
      path = cut === -1 ? '' : anchor.slice(cut).replace(/^\^/, '')
    } else if (body.startsWith('|') || body.endsWith('|')) {
      invalid.push({ source: line, reason: 'anchor | is not supported; rewrite with || or a substring' })
      continue
    }

    if (path === '' && host === null) {
      invalid.push({ source: line, reason: 'the rule matches nothing' })
      continue
    }

    rules.push({ source: line, allow, host, path, types, thirdPartyOnly, firstPartyOnly })
  }

  return { rules, invalid }
}

/** `*` is a wildcard, everything else is literal. Case-insensitive because URLs are. */
const wildcardMatch = (pattern: string, value: string): boolean => {
  if (!pattern.includes('*')) return value.includes(pattern)
  const parts = pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(parts.join('.*'), 'i').test(value)
}

const hostMatches = (suffix: string, host: string): boolean => host === suffix || host.endsWith('.' + suffix)

export interface Decision {
  blocked: boolean
  /** The rule that decided it, so a bug report can name a line instead of a behaviour. */
  by: string | null
}

const applies = (rule: CompiledRule, request: RuleRequest, url: URL): boolean => {
  if (rule.types.length > 0 && !rule.types.includes(request.resourceType)) return false
  if (rule.thirdPartyOnly && request.firstParty) return false
  if (rule.firstPartyOnly && !request.firstParty) return false
  if (rule.host !== null && !hostMatches(rule.host, url.hostname.toLowerCase())) return false
  if (rule.path === '') return true
  return wildcardMatch(rule.path.toLowerCase(), (url.pathname + url.search).toLowerCase())
}

/**
 * Decide one request.
 *
 * Both lists are scanned to the end before answering: the first matching allow rule decides, and a block
 * rule only counts when no allow rule matched anywhere in the list.
 */
export function shouldBlock(rules: readonly CompiledRule[], request: RuleRequest): Decision {
  if (!isWebUrl(request.url)) return { blocked: false, by: null }
  if (!BLOCKABLE.includes(request.resourceType)) return { blocked: false, by: null }

  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return { blocked: false, by: null }
  }

  let blocked: Decision = { blocked: false, by: null }
  for (const rule of rules) {
    if (!applies(rule, request, url)) continue
    if (rule.allow) return { blocked: false, by: rule.source }
    if (blocked.by === null) blocked = { blocked: true, by: rule.source }
  }
  return blocked
}

/**
 * The host a rule list should be keyed by for per-site exceptions.
 * Returns `null` for anything that is not a web page, so a caller cannot accidentally allowlist `aster:`.
 */
export function siteKey(url: string): string | null {
  if (!isWebUrl(url)) return null
  try {
    const parsed = new URL(url)
    return parsed.hostname.toLowerCase() || null
  } catch {
    return null
  }
}

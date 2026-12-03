/**
 * The declarativeNetRequest matcher: rules compiled once, indexed by a literal token from their url
 * filter (the way Chromium's url_pattern_index does), and one decision per request resolved with
 * Chrome's precedence rules.
 *
 * Precedence, in the order that matters:
 *   1. A rule's priority wins first.
 *   2. At equal priority, the action ranks: allow > allowAllRequests > block > upgradeScheme > redirect.
 *   3. `allow` and `allowAllRequests` suppress header changes below their priority too, which is why
 *      modifyHeaders lives in the same per-extension comparison instead of a separate pass.
 *
 * A per-extension comparison is deliberate: two extensions' rules do not compete with each other in
 * Chrome. One can block a request another allows; the block wins globally, and the allow still keeps
 * its own header rules from applying.
 */
import { getDomain } from 'tldts'

import type { HeaderInfo, RequestInfo, ResourceType, Rule, RuleActionType } from './types'
import { UrlPattern, linearRegExp, type LinearRegex } from './url-pattern'

interface Compiled {
  rule: Rule
  extensionId: string
  priority: number
  rank: number
  /** Its urlFilter, matched in linear time (url-pattern.ts). */
  pattern: UrlPattern | null
  /** Its regexFilter, on RE2 (linear time). */
  regexp: LinearRegex | null
}

/** Same-priority tie-break order (Chrome). */
const RANK: Record<RuleActionType, number> = {
  allow: 0,
  allowAllRequests: 1,
  block: 2,
  upgradeScheme: 3,
  redirect: 4,
  modifyHeaders: 5
}

export interface Decision {
  cancel?: boolean
  redirectUrl?: string
  requestHeaders: HeaderInfo[]
  responseHeaders: HeaderInfo[]
  /** For frame requests: extensions whose allowAllRequests matched, with its priority. */
  allowAll: Map<string, number>
  /** An extension's allow rule (or its frame's allowAllRequests) won for this request. */
  allowed?: boolean
}

/** Actions that need host access to the URL (Chrome refuses them otherwise). */
const NEEDS_HOST_ACCESS = new Set<RuleActionType>(['redirect', 'modifyHeaders', 'upgradeScheme'])

/**
 * Alphanumeric literals in a urlFilter that must appear in any matching URL as whole tokens: bounded by
 * separators or anchors, never next to a wildcard. These are the index keys.
 */
const filterTokens = (filter: string): string[] => {
  let source = filter
  let leftAnchored = false
  let rightAnchored = false
  if (source.startsWith('||') || source.startsWith('|')) {
    source = source.replace(/^\|\|?/, '')
    leftAnchored = true
  }
  if (source.endsWith('|')) {
    source = source.slice(0, -1)
    rightAnchored = true
  }
  const tokens: string[] = []
  for (const match of source.matchAll(/[a-zA-Z0-9]+/g)) {
    const start = match.index
    const end = start + match[0].length
    const before = start === 0 ? (leftAnchored ? '|' : '') : (source[start - 1] ?? '')
    const after = end === source.length ? (rightAnchored ? '|' : '') : (source[end] ?? '')
    if (before !== '' && before !== '*' && after !== '' && after !== '*' && match[0].length >= 3) {
      tokens.push(match[0].toLowerCase())
    }
  }
  return tokens
}

const urlTokens = (url: string): Set<string> => {
  const out = new Set<string>()
  for (const match of url.toLowerCase().matchAll(/[a-z0-9]{3,}/g)) out.add(match[0])
  return out
}

const hostOf = (url: string | undefined): string | null => {
  if (url === undefined) return null
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

const inDomains = (host: string | null, domains: readonly string[] | undefined): boolean =>
  host !== null && domains !== undefined && domains.some((domain) => {
    const lower = domain.toLowerCase()
    return host === lower || host.endsWith(`.${lower}`)
  })

export class RuleEngine {
  private readonly sources = new Map<string, Compiled[]>()
  private byToken = new Map<string, Compiled[]>()
  private fallback: Compiled[] = []
  private dirty = false
  /** Host permissions per extension: redirect / header / upgrade rules need them (Chrome). */
  private readonly hostAccess = new Map<string, (url: string) => boolean>()

  setHostAccess(extensionId: string, allowed: (url: string) => boolean): void {
    this.hostAccess.set(extensionId, allowed)
  }

  /** Replace one ruleset (static, dynamic or session) of an extension. */
  setRules(extensionId: string, rulesetId: string, rules: readonly Rule[]): void {
    const key = `${extensionId}\u0000${rulesetId}`
    if (rules.length === 0) this.sources.delete(key)
    else {
      const compiled: Compiled[] = []
      for (const rule of rules) {
        const next = compile(extensionId, rule)
        if (next !== null) compiled.push(next)
      }
      this.sources.set(key, compiled)
    }
    this.dirty = true
  }

  removeExtension(extensionId: string): void {
    for (const key of [...this.sources.keys()]) {
      if (key.startsWith(`${extensionId}\u0000`)) this.sources.delete(key)
    }
    this.dirty = true
  }

  get size(): number {
    let count = 0
    for (const rules of this.sources.values()) count += rules.length
    return count
  }

  /**
   * Decide what happens to a request. `allowAll` carries frame-level allowAllRequests from the document
   * that made it.
   */
  match(request: RequestInfo, allowAll: Map<string, number> = new Map()): Decision {
    if (this.dirty) this.rebuild()
    const decision: Decision = { requestHeaders: [], responseHeaders: [], allowAll: new Map() }
    // A document an extension allowed whole (allowAllRequests): its requests are allowed.
    if (allowAll.size > 0) decision.allowed = true
    const candidates = [...this.fallback]
    for (const token of urlTokens(request.url)) {
      const bucket = this.byToken.get(token)
      if (bucket !== undefined) candidates.push(...bucket)
    }
    if (candidates.length === 0) return decision

    const requestHost = hostOf(request.url)
    const initiatorHost = hostOf(request.initiator)
    const sameSite = initiatorHost === null || getDomain(initiatorHost) === getDomain(requestHost ?? '')
    const method = request.method.toLowerCase()

    // Per extension: the winning non-header rule, and the header rules.
    const perExtension = new Map<string, { best: Compiled | null; headers: Compiled[] }>()
    for (const candidate of candidates) {
      if (!matches(candidate, request, requestHost, initiatorHost, sameSite, method)) continue
      if (NEEDS_HOST_ACCESS.has(candidate.rule.action.type)) {
        const allowed = this.hostAccess.get(candidate.extensionId)
        if (allowed === undefined || !allowed(request.url)) continue
        if (request.initiator !== undefined && !allowed(request.initiator)) continue
      }
      let entry = perExtension.get(candidate.extensionId)
      if (entry === undefined) {
        entry = { best: null, headers: [] }
        perExtension.set(candidate.extensionId, entry)
      }
      if (candidate.rule.action.type === 'modifyHeaders') {
        entry.headers.push(candidate)
      } else if (
        entry.best === null ||
        candidate.priority > entry.best.priority ||
        (candidate.priority === entry.best.priority && candidate.rank < entry.best.rank)
      ) {
        entry.best = candidate
      }
    }

    let redirect: string | undefined
    let upgrade = false
    for (const [extensionId, { best, headers }] of perExtension) {
      const frameAllow = allowAll.get(extensionId)
      // A frame-level allowAllRequests acts like an allow rule at its priority.
      const action = best !== null && frameAllow !== undefined && best.priority <= frameAllow ? null : best
      const type = action?.rule.action.type
      if (type === 'allow' || type === 'allowAllRequests' || (best !== null && action === null)) {
        decision.allowed = true
      }
      if (type === 'block') decision.cancel = true
      else if (type === 'redirect' && redirect === undefined) redirect = redirectTarget(action!, request.url)
      else if (type === 'upgradeScheme') upgrade = true
      else if (type === 'allowAllRequests' && (request.type === 'main_frame' || request.type === 'sub_frame')) {
        decision.allowAll.set(extensionId, action!.priority)
      }

      // Header rules below a winning allow do not apply (Chrome).
      const allowFloor = Math.max(
        type === 'allow' || type === 'allowAllRequests' ? action!.priority : Number.NEGATIVE_INFINITY,
        frameAllow ?? Number.NEGATIVE_INFINITY
      )
      for (const header of headers.sort((a, b) => b.priority - a.priority)) {
        if (header.priority < allowFloor) continue
        decision.requestHeaders.push(...(header.rule.action.requestHeaders ?? []))
        decision.responseHeaders.push(...(header.rule.action.responseHeaders ?? []))
      }
    }
    if (decision.cancel === true) return { ...decision, requestHeaders: [], responseHeaders: [] }
    // Highest priority wins per header: after a set/remove, lower-priority operations are ignored.
    decision.requestHeaders = settleHeaders(decision.requestHeaders)
    decision.responseHeaders = settleHeaders(decision.responseHeaders)
    if (redirect !== undefined && redirect !== request.url) decision.redirectUrl = redirect
    else if (upgrade && request.url.startsWith('http://')) decision.redirectUrl = `https://${request.url.slice(7)}`
    return decision
  }

  private rebuild(): void {
    // Index each rule under its rarest token, so common words ("com", "example") do not make one huge
    // bucket that every request has to scan.
    const all = [...this.sources.values()].flat()
    const tokensOf = new Map<Compiled, string[]>()
    const frequency = new Map<string, number>()
    for (const candidate of all) {
      const tokens =
        candidate.regexp === null && candidate.rule.condition.urlFilter !== undefined
          ? filterTokens(candidate.rule.condition.urlFilter)
          : []
      tokensOf.set(candidate, tokens)
      for (const token of new Set(tokens)) frequency.set(token, (frequency.get(token) ?? 0) + 1)
    }
    this.byToken = new Map()
    this.fallback = []
    for (const candidate of all) {
      let pick: string | null = null
      for (const token of tokensOf.get(candidate) ?? []) {
        const count = frequency.get(token) ?? 0
        if (pick === null || count < (frequency.get(pick) ?? 0) || (count === frequency.get(pick) && token.length > pick.length)) {
          pick = token
        }
      }
      if (pick === null) {
        this.fallback.push(candidate)
      } else {
        const bucket = this.byToken.get(pick)
        if (bucket !== undefined) bucket.push(candidate)
        else this.byToken.set(pick, [candidate])
      }
    }
    this.dirty = false
  }
}

/** A `set`/`remove` settles a header name; only `append` leaves later operations applicable. */
const settleHeaders = (operations: readonly HeaderInfo[]): HeaderInfo[] => {
  const decided = new Set<string>()
  return operations.filter((operation) => {
    const key = operation.header.toLowerCase()
    if (decided.has(key)) return false
    if (operation.operation !== 'append') decided.add(key)
    return true
  })
}

/** Whether a regexFilter is one this build runs (`dnr.isRegexSupported`). */
export const isSafeRegex = (source: string): boolean => linearRegExp(source) !== null

const compile = (extensionId: string, rule: Rule): Compiled | null => {
  const { condition, action } = rule
  if (action === undefined || !(action.type in RANK)) return null
  let regexp: LinearRegex | null = null
  let pattern: UrlPattern | null = null
  if (condition.regexFilter !== undefined) {
    regexp = linearRegExp(condition.regexFilter, condition.isUrlFilterCaseSensitive)
    // Not one RE2 (and so Chrome) would run: the rule is rejected, as Chromium rejects it.
    if (regexp === null) return null
  } else if (condition.urlFilter !== undefined) {
    pattern = new UrlPattern(condition.urlFilter, condition.isUrlFilterCaseSensitive)
  }
  return {
    rule,
    extensionId,
    priority: rule.priority ?? 1,
    rank: RANK[action.type],
    pattern,
    regexp
  }
}

const matches = (
  candidate: Compiled,
  request: RequestInfo,
  requestHost: string | null,
  initiatorHost: string | null,
  sameSite: boolean,
  method: string
): boolean => {
  const condition = candidate.rule.condition
  if (candidate.pattern !== null && !candidate.pattern.test(request.url)) return false
  if (candidate.regexp !== null && !candidate.regexp.test(request.url)) return false
  if (condition.resourceTypes !== undefined) {
    if (!condition.resourceTypes.includes(request.type)) return false
  } else if (request.type === 'main_frame' || condition.excludedResourceTypes?.includes(request.type) === true) {
    // Without resourceTypes, rules match everything except main frames.
    return false
  }
  if (condition.requestMethods !== undefined && !condition.requestMethods.includes(method as never)) return false
  if (condition.excludedRequestMethods?.includes(method as never) === true) return false
  if (condition.requestDomains !== undefined && !inDomains(requestHost, condition.requestDomains)) return false
  if (inDomains(requestHost, condition.excludedRequestDomains)) return false
  const initiators = condition.initiatorDomains ?? condition.domains
  if (initiators !== undefined && !inDomains(initiatorHost, initiators)) return false
  if (inDomains(initiatorHost, condition.excludedInitiatorDomains ?? condition.excludedDomains)) return false
  if (condition.domainType === 'firstParty' && !sameSite) return false
  if (condition.domainType === 'thirdParty' && sameSite) return false
  if (condition.tabIds !== undefined && !condition.tabIds.includes(request.tabId)) return false
  if (condition.excludedTabIds?.includes(request.tabId) === true) return false
  return true
}

const redirectTarget = (candidate: Compiled, url: string): string | undefined => {
  const redirect = candidate.rule.action.redirect
  if (redirect === undefined) return undefined
  if (redirect.url !== undefined) return redirect.url
  if (redirect.extensionPath !== undefined) {
    const path = redirect.extensionPath.startsWith('/') ? '' : '/'
    return `chrome-extension://${candidate.extensionId}${path}${redirect.extensionPath}`
  }
  if (redirect.regexSubstitution !== undefined && candidate.regexp !== null) {
    const groups = candidate.regexp.exec(url)
    if (groups === null) return undefined
    return redirect.regexSubstitution.replace(/\\(\d)/g, (_whole, index: string) => groups[Number(index)] ?? '')
  }
  if (redirect.transform !== undefined) {
    try {
      const target = new URL(url)
      const transform = redirect.transform
      if (transform.scheme !== undefined) target.protocol = `${transform.scheme}:`
      if (transform.host !== undefined) target.hostname = transform.host
      if (transform.port !== undefined) target.port = transform.port
      if (transform.path !== undefined) target.pathname = transform.path
      if (transform.query !== undefined) target.search = transform.query
      if (transform.queryTransform !== undefined) {
        for (const parameter of transform.queryTransform.removeParams ?? []) target.searchParams.delete(parameter)
        for (const { key, value, replaceOnly } of transform.queryTransform.addOrReplaceParams ?? []) {
          if (replaceOnly === true && !target.searchParams.has(key)) continue
          target.searchParams.set(key, value)
        }
      }
      if (transform.fragment !== undefined) target.hash = transform.fragment
      if (transform.username !== undefined) target.username = transform.username
      if (transform.password !== undefined) target.password = transform.password
      return target.toString()
    } catch {
      return undefined
    }
  }
  return undefined
}

/** Electron's webRequest resourceType → DNR's resource type. */
export const toResourceType = (electronType: string): ResourceType => {
  switch (electronType) {
    case 'mainFrame':
      return 'main_frame'
    case 'subFrame':
      return 'sub_frame'
    case 'stylesheet':
    case 'script':
    case 'image':
    case 'font':
    case 'object':
    case 'ping':
    case 'media':
      return electronType
    case 'xhr':
      return 'xmlhttprequest'
    case 'cspReport':
      return 'csp_report'
    case 'webSocket':
      return 'websocket'
    default:
      return 'other'
  }
}

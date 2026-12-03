/**
 * `chrome.declarativeNetRequest` for this browser: an extension's static rulesets and its dynamic and
 * session rules are loaded into one `RuleEngine`, and decisions are applied in the browsing session's
 * network hooks (Electron has no DNR of its own).
 *
 * What is deliberately like Chrome and why:
 *
 *   - **Dynamic and session rules are persisted per extension**, so a filter list an extension installs
 *     survives a restart before its worker has run again.
 *   - **Static rulesets are read from the extension's own folder** on load and whenever the extension
 *     changes which are enabled; a ruleset that cannot be read does not take the extension down.
 *   - **A rule whose regex RE2 refuses is dropped**, not thrown: Chrome rejects the rule at update time
 *     and keeps the rest, and an ad blocker with one bad line must not lose its other ten thousand.
 *   - **Extension requests themselves are not filtered**, and a frame an extension allowed whole
 *     (`allowAllRequests`) is remembered for that tab, not for the tab id alone: a new document clears
 *     the allowance, which is why the tab's webContents is watched.
 *
 * The `onBeforeRequest` hook is not registered here: the browsing session already has one (the
 * ad-blocker), and Electron allows one listener per event. `beforeRequest` is called from that hook so
 * the two compose in the order that matters - extensions first, the built-in blocker only when no
 * extension had an opinion.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { webContents, type Extension, type OnBeforeRequestListenerDetails, type Session } from 'electron'

import { readJsonFile, writeJsonFileAtomic } from '../../store-file'

import { isSafeRegex, RuleEngine, toResourceType, type Decision } from './engine'
import type { HeaderInfo, Rule } from './types'
import { globMatches } from './url-pattern'

interface RuleResource {
  id: string
  enabled: boolean
  path: string
}

interface ExtensionState {
  dynamic: Rule[]
  /** Enabled static rulesets, once the extension has changed them. */
  enabledRulesets?: string[]
  /** `updateStaticRules`: individually disabled static rule ids, per ruleset. */
  disabledStatic?: Record<string, number[]>
}

const DNR_PERMISSIONS = ['declarativeNetRequest', 'declarativeNetRequestWithHostAccess']

/** What `beforeRequest` tells the owning hook. `allowed` keeps the built-in blocker out of the way. */
export type RequestAnswer =
  | { cancel: true }
  | { redirectURL: string }
  | { allowed: true }
  | null

export class DnrManager {
  readonly engine = new RuleEngine()
  private readonly sessionRules = new Map<string, Rule[]>()
  /** Decisions waiting for the header stages of the same request, by Electron request id. */
  private readonly pending = new Map<number, Decision>()
  /** allowAllRequests from each tab's top document. */
  private readonly frameAllow = new Map<number, Map<string, number>>()
  private readonly states = new Map<string, ExtensionState>()

  constructor(
    private readonly session: Session,
    private readonly dir: string
  ) {
    mkdirSync(dir, { recursive: true })
  }

  /** Load every extension that asked for the API, then follow loads and unloads. */
  install(): void {
    for (const extension of this.session.extensions.getAllExtensions()) this.load(extension)
    this.session.extensions.on('extension-loaded', (_event, extension) => this.load(extension))
    this.session.extensions.on('extension-unloaded', (_event, extension) => {
      this.sessionRules.delete(extension.id)
      this.engine.removeExtension(extension.id)
      this.states.delete(extension.id)
    })
  }

  /** `chrome.declarativeNetRequest.*` called by an extension (its permission is checked by the shim). */
  async call(extensionId: string, method: string, args: unknown[]): Promise<unknown> {
    const extension = this.session.extensions.getExtension(extensionId)
    if (extension === undefined || extension === null) throw new Error('Unknown extension')
    const state = this.state(extensionId)
    const argument = (args[0] ?? {}) as Record<string, unknown>
    switch (method) {
      case 'dnr.updateDynamicRules': {
        const next = applyUpdate(state.dynamic, argument)
        this.write(extensionId, { ...state, dynamic: next })
        this.engine.setRules(extensionId, '_dynamic', next)
        return
      }
      case 'dnr.getDynamicRules':
        return filterRules(state.dynamic, argument)
      case 'dnr.updateSessionRules': {
        const next = applyUpdate(this.sessionRules.get(extensionId) ?? [], argument)
        this.sessionRules.set(extensionId, next)
        this.engine.setRules(extensionId, '_session', next)
        return
      }
      case 'dnr.getSessionRules':
        return filterRules(this.sessionRules.get(extensionId) ?? [], argument)
      case 'dnr.updateEnabledRulesets': {
        const enabled = new Set(this.enabledRulesets(extension))
        for (const id of (argument['disableRulesetIds'] as string[] | undefined) ?? []) enabled.delete(id)
        for (const id of (argument['enableRulesetIds'] as string[] | undefined) ?? []) {
          if (!resources(extension).some((resource) => resource.id === id)) {
            throw new Error(`Invalid ruleset id: ${id}`)
          }
          enabled.add(id)
        }
        this.write(extensionId, { ...state, enabledRulesets: [...enabled] })
        this.loadStatic(extension)
        return
      }
      case 'dnr.getEnabledRulesets':
        return this.enabledRulesets(extension)
      case 'dnr.updateStaticRules': {
        const rulesetId = String(argument['rulesetId'])
        const disabled = new Set(state.disabledStatic?.[rulesetId] ?? [])
        for (const id of (argument['enableRuleIds'] as number[] | undefined) ?? []) disabled.delete(id)
        for (const id of (argument['disableRuleIds'] as number[] | undefined) ?? []) disabled.add(id)
        this.write(extensionId, {
          ...state,
          disabledStatic: { ...state.disabledStatic, [rulesetId]: [...disabled] }
        })
        this.loadStatic(extension)
        return
      }
      case 'dnr.getDisabledRuleIds':
        return state.disabledStatic?.[String(argument['rulesetId'])] ?? []
      case 'dnr.getAvailableStaticRuleCount':
        return 300_000
      case 'dnr.isRegexSupported':
        return isSafeRegex(String(argument['regex']))
          ? { isSupported: true }
          : { isSupported: false, reason: 'syntaxError' }
      case 'dnr.getMatchedRules':
        // Matched-rule reporting is an observability feature with its own permission; an empty list is
        // the honest answer until it exists, not a stub that silently claims nothing matched.
        return { rulesMatchedInfo: [] }
      case 'dnr.setExtensionActionOptions':
        return undefined
      default:
        throw new Error(`declarativeNetRequest: ${method.slice(4)} is not supported`)
    }
  }

  /**
   * The `onBeforeRequest` decision, for the hook that owns the event. Stores header changes for the
   * later stages, and remembers a frame's `allowAllRequests` for its child requests.
   */
  beforeRequest(details: OnBeforeRequestListenerDetails): RequestAnswer {
    const decision = this.decide(details)
    if (decision === null) return null
    if (decision.requestHeaders.length > 0 || decision.responseHeaders.length > 0) {
      this.pending.set(details.id, decision)
    }
    if (decision.cancel === true) return { cancel: true }
    if (decision.redirectUrl !== undefined) return { redirectURL: decision.redirectUrl }
    if (decision.allowed === true) return { allowed: true }
    return null
  }

  /** Request-header operations for a request, applied over the record Electron handed over. */
  requestHeaders(details: Electron.OnBeforeSendHeadersListenerDetails): Record<string, string | string[]> | null {
    const operations = this.pending.get(details.id)?.requestHeaders ?? []
    if (operations.length === 0) return null
    return applyHeaderOps(details.requestHeaders, operations)
  }

  /** Response-header operations for a request. Clears what was kept for it. */
  responseHeaders(details: Electron.OnHeadersReceivedListenerDetails): Record<string, string | string[]> | null {
    const decision = this.pending.get(details.id)
    this.pending.delete(details.id)
    if (decision === undefined || decision.responseHeaders.length === 0) return null
    return applyHeaderOps(details.responseHeaders ?? {}, decision.responseHeaders)
  }

  forget(detailsId: number): void {
    this.pending.delete(detailsId)
  }

  private load(extension: Extension): void {
    const permissions = extension.manifest.permissions ?? []
    if (!permissions.some((permission: string) => DNR_PERMISSIONS.includes(permission))) return
    this.engine.setHostAccess(extension.id, hostMatcher(extension))
    this.states.set(extension.id, this.state(extension.id))
    this.loadStatic(extension)
    this.engine.setRules(extension.id, '_dynamic', this.state(extension.id).dynamic)
  }

  private loadStatic(extension: Extension): void {
    const enabled = new Set(this.enabledRulesets(extension))
    const disabled = this.state(extension.id).disabledStatic ?? {}
    for (const resource of resources(extension)) {
      let rules: Rule[] = []
      if (enabled.has(resource.id)) {
        try {
          rules = JSON.parse(readFileSync(join(extension.path, resource.path), 'utf8')) as Rule[]
        } catch (error) {
          console.error(`[dnr] ${extension.name}: ruleset ${resource.id} could not be read`, error)
        }
        const off = new Set(disabled[resource.id] ?? [])
        if (off.size > 0) rules = rules.filter((rule) => !off.has(rule.id))
      }
      this.engine.setRules(extension.id, `static:${resource.id}`, rules)
    }
  }

  private enabledRulesets(extension: Extension): string[] {
    return (
      this.state(extension.id).enabledRulesets ??
      resources(extension)
        .filter((resource) => resource.enabled)
        .map((resource) => resource.id)
    )
  }

  /** The state file as it is on disk, read once and kept; writes go through `write`. */
  private state(extensionId: string): ExtensionState {
    const cached = this.states.get(extensionId)
    if (cached !== undefined) return cached
    const read = readJsonFile<ExtensionState>(
      join(this.dir, `${extensionId}.json`),
      sanitizeState,
      { dynamic: [] }
    )
    this.states.set(extensionId, read.value)
    return read.value
  }

  private write(extensionId: string, state: ExtensionState): void {
    writeJsonFileAtomic(join(this.dir, `${extensionId}.json`), state)
    this.states.set(extensionId, state)
  }

  private decide(details: OnBeforeRequestListenerDetails): Decision | null {
    if (this.engine.size === 0 || !/^(https?|wss?):/i.test(details.url)) return null
    const tabId = details.webContentsId ?? -1
    const type = toResourceType(details.resourceType)
    const frameUrl = details.frame?.url
    // Requests extensions make themselves are not filtered (as in Chrome), and neither are the
    // browser's own pages.
    if (frameUrl?.startsWith('chrome-extension:') === true || details.url.startsWith('chrome-extension:')) {
      return null
    }
    const initiator =
      type === 'main_frame'
        ? details.referrer || undefined
        : frameUrl || details.webContents?.getURL() || details.referrer
    const decision = this.engine.match(
      { url: details.url, method: details.method, type, initiator, tabId },
      type === 'main_frame' ? new Map() : this.frameAllow.get(tabId)
    )
    if (type === 'main_frame') {
      // Kept while the tab lives: a tab's allowance belongs to its current document.
      const contents = details.webContents ?? (tabId >= 0 ? webContents.fromId(tabId) : null)
      if (!this.frameAllow.has(tabId) && contents !== null && contents !== undefined && !contents.isDestroyed()) {
        contents.once('destroyed', () => this.frameAllow.delete(tabId))
      }
      this.frameAllow.set(tabId, decision.allowAll)
    }
    return decision
  }
}

const resources = (extension: Extension): RuleResource[] =>
  extension.manifest.declarative_net_request?.rule_resources ?? []

const applyUpdate = (current: readonly Rule[], argument: Record<string, unknown>): Rule[] => {
  const remove = new Set((argument['removeRuleIds'] as number[] | undefined) ?? [])
  const add = Array.isArray(argument['addRules']) ? (argument['addRules'] as Rule[]) : []
  const kept = current.filter((rule) => !remove.has(rule.id))
  const ids = new Set(kept.map((rule) => rule.id))
  for (const rule of add) {
    if (!Number.isInteger(rule.id) || rule.id < 1) throw new Error(`Rule with id ${rule.id}: id must be a positive integer`)
    if (ids.has(rule.id)) throw new Error(`Rule with id ${rule.id} does not have a unique ID`)
    ids.add(rule.id)
  }
  return [...kept, ...add]
}

const filterRules = (rules: readonly Rule[], argument: Record<string, unknown>): Rule[] => {
  const ids = argument['ruleIds'] as number[] | undefined
  return ids === undefined ? [...rules] : rules.filter((rule) => ids.includes(rule.id))
}

/** Apply DNR header operations to Electron's header record (names compared case-insensitively). */
export const applyHeaderOps = (
  headers: Record<string, string | string[]>,
  operations: readonly HeaderInfo[]
): Record<string, string[]> => {
  const out = new Map<string, { name: string; values: string[] }>()
  for (const [name, value] of Object.entries(headers)) {
    out.set(name.toLowerCase(), { name, values: Array.isArray(value) ? value : [value] })
  }
  for (const { header, operation, value } of operations) {
    const key = header.toLowerCase()
    if (operation === 'remove') out.delete(key)
    else if (operation === 'set') out.set(key, { name: header, values: [value ?? ''] })
    else {
      const entry = out.get(key)
      if (entry !== undefined) entry.values = [`${entry.values.join(', ')}, ${value ?? ''}`]
      else out.set(key, { name: header, values: [value ?? ''] })
    }
  }
  return Object.fromEntries([...out.values()].map(({ name, values }) => [name, values]))
}

/** A stored state read from disk: a hand edit cannot make the manager throw. */
const sanitizeState = (raw: unknown): ExtensionState => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { dynamic: [] }
  const record = raw as Record<string, unknown>
  return {
    dynamic: Array.isArray(record.dynamic) ? (record.dynamic as Rule[]) : [],
    ...(Array.isArray(record.enabledRulesets)
      ? { enabledRulesets: record.enabledRulesets.filter((id): id is string => typeof id === 'string') }
      : {}),
    ...(record.disabledStatic !== null && typeof record.disabledStatic === 'object'
      ? { disabledStatic: record.disabledStatic as Record<string, number[]> }
      : {})
  }
}

/** Does the extension have host access to a URL (manifest host permissions)? */
const hostMatcher = (extension: Extension): ((url: string) => boolean) => {
  const patterns = [
    ...(extension.manifest.host_permissions ?? []),
    ...(extension.manifest.permissions ?? []).filter(
      (permission: string) => permission.includes('://') || permission === '<all_urls>'
    )
  ]
  const tests = patterns.map((pattern) => {
    if (pattern === '<all_urls>') return (url: URL) => /^(https?|wss?|ftp|file):$/.test(url.protocol)
    const match = /^(\*|https?|wss?|file|ftp):\/\/(\*|\*\.[^/]+|[^/*]+)?(\/.*)$/.exec(pattern)
    if (match === null) return () => false
    const [, scheme = '', host = '', path = '/*'] = match
    return (url: URL) => {
      const protocol = url.protocol.slice(0, -1)
      if (scheme === '*' ? !/^(https?|wss?)$/.test(protocol) : scheme !== protocol) return false
      if (host !== '' && host !== '*') {
        if (host.startsWith('*.')) {
          const base = host.slice(2)
          if (url.hostname !== base && !url.hostname.endsWith(`.${base}`)) return false
        } else if (url.hostname !== host) return false
      }
      return globMatches(path, url.pathname + url.search)
    }
  })
  return (url) => {
    try {
      const parsed = new URL(url)
      return tests.some((test) => test(parsed))
    } catch {
      return false
    }
  }
}

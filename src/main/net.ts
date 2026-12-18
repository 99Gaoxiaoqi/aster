/**
 * Network services: the proxy, the ad blocker and the browser identity.
 *
 * Moved out of `src/main/index.ts` (#151 cut 2). The functions are the originals, character for
 * character, except for the two store reads that now go through the `getAdblock` / `getSubscriptions`
 * thunks: `index.ts` still creates those stores in bootstrap and remains their only owner. Everything
 * else below (the compiled rule cache, the counters, the header writers) is net-side state that only
 * these functions touch.
 *
 * Why a factory rather than module-level state: the composition root already owns the two stores and
 * the two session maps. Passing them in keeps that ownership visible at the one call site; the factory
 * itself holds no second copy of anything the root owns.
 */

import { app, session as electronSession, webContents, type OnBeforeSendHeadersListenerDetails, type Session } from 'electron'

import type { AdblockStore } from './adblock-store'
import type { AdblockSubscriptions } from './adblock-subscriptions'
import { compileRules, indexRules, shouldBlockIndexed, type RuleIndex } from './adblock'
import { allowlisted, hostOf, judgeable, sameSite, toEngineType } from './adblock-net'
import { privateSessionFor } from './browser-manager'
import {
  acceptLanguages,
  chromeUserAgent,
  clientHintHeaders,
  describeIdentity,
  languageTags,
  presentsAsChrome,
  setReportedLanguages
} from './browser-identity'
import type { DnrManager } from './extensions/dnr/manager'
import { protectedFromExtensions } from './extensions/protected-pages'
import { installPageIdentityPreload } from './page-identity-preload'
import { toElectronProxy, type ElectronProxyConfig } from './proxy'
import { registerProxyRuleApplier, routeProxyRules } from './proxy-bridge'
import { installAuthRuntime } from './auth-runtime'
import { ensureCertificateVerifier, installCertificateRuntime } from './certificate-runtime'
import { applyWebRtcPolicy, DEFAULT_WEBRTC_POLICY, type WebRtcPolicy } from '../shared/webrtc-policy'
import type { SettingsStore } from './settings-store'

/** The stores and session maps the composition root owns; every one is read per call, never captured. */
export interface NetServiceDeps {
  getProxy: () => ReturnType<SettingsStore['getProxy']> | undefined
  privateWindowSessions: ReadonlyMap<number, Session>
  profileSessions: ReadonlyMap<string, Session>
  getAdblock: () => AdblockStore | null
  getSubscriptions: () => AdblockSubscriptions | null
}

export interface NetServices {
  applyProxyToSessions: (proxy?: ReturnType<SettingsStore['getProxy']>) => void
  applyBrowserIdentity: (target: Session) => void
  installAdblock: (bucket: number, target: Session, extensionRules?: DnrManager | null) => void
  addOneShotHeaders: (session: Session, url: string, headers: Record<string, string>) => void
  blockedTotal: () => number
  blockedCounts: Map<number, number>
  syncSubscriptions: () => void
  /** A subscription refresh changed the rules; the next request recompiles the index. */
  invalidateRules: () => void
}

export function createNetServices(deps: NetServiceDeps): NetServices {
  const { getProxy, privateWindowSessions, profileSessions, getAdblock, getSubscriptions } = deps
  installAuthRuntime()
  installCertificateRuntime()

  /**
   * Apply the proxy to every session, not just the default one.
   *
   * `setProxy` is per session, and a private tab lives in its own partition - so a proxy set on the
   * default session alone is a proxy that the private tab walks around. That is worse than no proxy:
   * the person set it precisely so that the traffic they would not want seen goes through it.
   */
  function applyProxyRulesToNetwork(rules: ElectronProxyConfig, privateOnly = false): void {
    const targets = new Set(
      privateOnly
        ? [privateSessionFor(), ...privateWindowSessions.values()]
        : [electronSession.defaultSession, ...profileSessions.values()]
    )
    for (const target of targets) {
      ensureCertificateVerifier(target)
      // Pooled sockets can keep using the old proxy after setProxy; Chromium asks callers to close
      // them explicitly so a change is effective for the next request, not the next launch.
      void target
        .setProxy(rules)
        .then(() => target.closeAllConnections())
        .catch(() => undefined)
    }
    if (!privateOnly && app.isReady()) void app.setProxy(rules).catch(() => undefined)
  }

  registerProxyRuleApplier(applyProxyRulesToNetwork)

  function applyProxyToSessions(proxy = getProxy()): void {
    // The WebRTC policy is a per-webContents setting; apply it alongside every proxy update so a
    // settings change takes effect on already-open tabs and not only on the next launch.
    applyWebRtcPolicy(webContents.getAllWebContents(), proxy?.webRtcPolicy ?? DEFAULT_WEBRTC_POLICY)
    if (proxy === undefined) return
    const rules = toElectronProxy(proxy)
    if (routeProxyRules(rules)) return
    applyProxyRulesToNetwork(rules, false)
    applyProxyRulesToNetwork(rules, true)
  }

  /**
   * The blocker, attached to the network.
   *
   * Until now the engine and its settings existed and nothing on the request path asked either of them
   * anything - the settings page said so in as many words. A rule engine that is not in the way of a
   * request is a list of strings.
   *
   * Rules are compiled once per change, not per request: compiling thousands of lines inside an
   * `onBeforeRequest` handler would put the parser on the critical path of every image on every page.
   */
  let subscriptionTimers: NodeJS.Timeout[] = []
  let compiledFrom = ''
  const compiledRulesCache: ReturnType<typeof compileRules> = { rules: [], invalid: [] }
  /** Rebuilt when the user's rules or the subscriptions change, never per request. */
  let compiledIndex: RuleIndex = indexRules([])
  let compiledDirty = true
  const blockedCounts = new Map<number, number>()
  /** The frame's url per webContents: `firstParty` needs it, and only the first request carries it. */
  const frameUrls = new Map<number, string>()

  /**
   * The rules in force: the user's own lines plus every enabled subscription, compiled once per change.
   *
   * Subscription rules are indexed by host because EasyList is large and mostly host-scoped; scanning it
   * per request would make the blocker the slowest part of loading a page.
   */
  function currentRules(): { rules: ReturnType<typeof compileRules>['rules']; index: RuleIndex } {
    const state = getAdblock()?.get()
    const subscriptions = getSubscriptions()
    const source = state === undefined ? '' : state.rules.join('\n')
    if (compiledDirty || source !== compiledFrom) {
      compiledRulesCache.rules = compileRules(source).rules
      compiledRulesCache.invalid = []
      compiledFrom = source
      compiledDirty = false
      compiledIndex = indexRules([...compiledRulesCache.rules, ...(subscriptions?.rules() ?? [])])
    }
    return { rules: compiledRulesCache.rules, index: compiledIndex }
  }

  /** Turn subscription refreshing on with blocking, off without it: off costs no network. */
  function syncSubscriptions(): void {
    for (const timer of subscriptionTimers) clearTimeout(timer)
    subscriptionTimers = []
    const subscriptions = getSubscriptions()
    if (getAdblock()?.get().enabled !== true || subscriptions === null) return
    const first = setTimeout(() => void subscriptions?.refresh(), 60_000)
    const daily = setInterval(() => void subscriptions?.refresh(), 6 * 60 * 60 * 1000)
    first.unref()
    daily.unref()
    subscriptionTimers = [first, daily]
  }

  /** Blocked requests, across every session bucket. */
  function blockedTotal(): number {
    let total = 0
    for (const count of blockedCounts.values()) total += count
    return total
  }

  /**
   * Present as Chrome, consistently.
   *
   * Three things have to agree, and the reason is a specific rejection rather than a principle: a UA that
   * says Chrome, an Accept-Language list shaped the way Chrome's is, and a `window.chrome.app` that is not
   * the empty stub Electron ships. Google's sign-in reads a Chrome UA with an empty `chrome` object as an
   * embedded browser and refuses it. Two of the three is worse than none, because it looks right.
   *
   * The UA and the header are set once per session; the injected object is per page, which is why it also
   * runs on every navigation - a new document has a new `window`.
   */
  /** Per-session header writers, applied by the one network hook (browser identity + extension rules). */
  const identityWriters = new Map<Session, (details: OnBeforeSendHeadersListenerDetails) => void>()
  /**
   * One-shot headers Aster itself needs on a request it starts (a media download's Referer).
   * Chromium drops a header given to `downloadURL`; the session's one request hook is the only place
   * that can put it back, and a rule is consumed by the matching request.
   */
  const oneShotRequestHeaders = new WeakMap<Session, Map<string, Record<string, string>>>()

  function addOneShotHeaders(session: Session, url: string, headers: Record<string, string>): void {
    const rules = oneShotRequestHeaders.get(session) ?? new Map<string, Record<string, string>>()
    rules.set(url, headers)
    oneShotRequestHeaders.set(session, rules)
  }

  function applyOneShotHeaders(target: Session, details: OnBeforeSendHeadersListenerDetails): void {
    const rules = oneShotRequestHeaders.get(target)
    const headers = rules?.get(details.url)
    if (rules === undefined || headers === undefined) return
    rules.delete(details.url)
    for (const [name, value] of Object.entries(headers)) details.requestHeaders[name] = value
  }

  function applyBrowserIdentity(target: Session): void {
    // The page-side members live in a frame preload, before every document and subframe script.
    installPageIdentityPreload(target)
    const locale = app.getLocale() === '' ? 'zh-CN' : app.getLocale()
    // Read the engine UA before changing `app.userAgentFallback`: the fallback is also what an unset
    // session reports, so updating it first would make this look like a native Chrome session and skip
    // the session UA, Accept-Language and client-hint writers below.
    const currentUserAgent = target.getUserAgent()
    // A build that already is Chrome is left alone: setting the UA on one of those takes its client hints away,
    // which is the opposite of the point. `presentsAsChrome` asks the engine rather than reading a flag, so a
    // future stock Electron that drops its own token is handled without an edit here.
    if (presentsAsChrome(currentUserAgent)) {
      applyUserAgentFallback()
      console.log(`[identity] the engine presents as Chrome already; nothing to set`)
      return
    }
    applyUserAgentFallback()
    const userAgent = chromeUserAgent(currentUserAgent)
    const hints = clientHintHeaders(userAgent)
    // Pages read `navigator.languages` too, and it has to say what the header says. Set here because the
    // locale is decided once; each tab's frame preload reads this value when the view is created.
    setReportedLanguages(languageTags(locale))
    target.setUserAgent(userAgent, acceptLanguages(locale))
    // Kept as a writer rather than registered here: the session's one onBeforeSendHeaders listener is
    // installed with the network rules, because extension header rules need the same stage and Electron
    // refuses a second listener for an event.
    identityWriters.set(target, (details) => {
      // Only headers, never the whole set: replacing the object would drop cookies, referrers and the origin.
      // Client hints are set here rather than left to Chromium because Chromium's own say "Chromium", and no
      // released Google Chrome reports that brand without also reporting "Google Chrome".
      details.requestHeaders['Accept-Language'] = acceptLanguages(locale)
      for (const [name, value] of Object.entries(hints)) details.requestHeaders[name] = value
    })
    const plan = describeIdentity({
      userAgent: target.getUserAgent(),
      // The session cannot tell us what it sends, so the plan is given the value that is about to be set:
      // reporting a change that was never needed is noise, and reporting none when one is needed is worse.
      acceptLanguage: acceptLanguages(locale),
      hasChromeApp: false,
      namesChromeBrand: false,
      locale
    })
    // The plan, not a boolean: when a login is refused, "which of the three was still wrong" is the only
    // useful fact, and it is gone by the time anybody asks unless it was written down here.
    console.log(`[identity] locale=${locale} changes=${plan.changes.join(',') || 'none'} ua=${plan.userAgent}`)
  }

  /** The fallback UA covers requests outside a session (utility processes and net.fetch defaults). */
  function applyUserAgentFallback(): void {
    const fallback = app.userAgentFallback
    if (presentsAsChrome(fallback)) return
    const identity = chromeUserAgent(fallback)
    if (identity !== fallback) app.userAgentFallback = identity
  }

  const currentWebRtcPolicy = (): WebRtcPolicy => getProxy()?.webRtcPolicy ?? DEFAULT_WEBRTC_POLICY
  app.on('web-contents-created', (_event, contents) => {
    applyWebRtcPolicy([contents], currentWebRtcPolicy())
  })

  /**
   * The session's network rules: extension DNR first, the built-in blocker only when no extension had an
   * opinion, and the browser-identity headers on the way out.
   *
   * One function installs all four listeners because Electron allows one listener per webRequest event:
   * the identity layer and extension header rules both belong on `onBeforeSendHeaders`, and two
   * registrations would mean the second silently replacing the first.
   */
  function installAdblock(bucket: number, target: Session, extensionRules: DnrManager | null = null): void {
    target.webRequest.onBeforeSendHeaders((details, callback) => {
      applyOneShotHeaders(target, details)
      identityWriters.get(target)?.(details)
      const modified = extensionRules?.requestHeaders(details) ?? null
      callback({ requestHeaders: modified ?? details.requestHeaders })
    })
    target.webRequest.onHeadersReceived((details, callback) => {
      const modified = extensionRules?.responseHeaders(details) ?? null
      callback(modified === null ? {} : { responseHeaders: modified })
    })
    const done = (details: { id: number }): void => extensionRules?.forget(details.id)
    target.webRequest.onCompleted(done)
    target.webRequest.onErrorOccurred(done)

    target.webRequest.onBeforeRequest((details, callback) => {
      if (details.webContentsId !== undefined && details.resourceType === 'mainFrame') {
        frameUrls.set(details.webContentsId, details.url)
      }

      if (protectedFromExtensions(details.url) || (details.frame?.url !== undefined && protectedFromExtensions(details.frame.url))) {
        callback({})
        return
      }

      // Extensions first (their own content blockers are ahead of the browser's): a block or redirect
      // stands, and an allow rule keeps the built-in blocker out of it.
      const extensionAnswer = extensionRules?.beforeRequest(details) ?? null
      if (extensionAnswer !== null) {
        if ('cancel' in extensionAnswer) return callback({ cancel: true })
        if ('redirectURL' in extensionAnswer) return callback({ redirectURL: extensionAnswer.redirectURL })
        if ('allowed' in extensionAnswer) return callback({})
      }

      const state = getAdblock()?.get()
      // Off, or not a web request: let it through without even looking at the rules.
      if (state === undefined || !state.enabled || !judgeable(details.url)) {
        callback({})
        return
      }

      const host = hostOf(details.url)
      const pageUrl = details.webContentsId === undefined ? null : frameUrls.get(details.webContentsId) ?? null
      // An allowlisted site is untouched, including its third-party requests: that is what the setting
      // is for, and a rule that still fires there reads as the allowlist not working.
      if (
        host === null ||
        allowlisted(state.allowlist, host) ||
        (pageUrl !== null && allowlisted(state.allowlist, hostOf(pageUrl)))
      ) {
        callback({})
        return
      }

      const decision = shouldBlockIndexed(currentRules().index, {
        url: details.url,
        resourceType: toEngineType(details.resourceType),
        firstParty: sameSite(host, pageUrl === null ? null : hostOf(pageUrl))
      })

      if (decision.blocked) {
        blockedCounts.set(bucket, (blockedCounts.get(bucket) ?? 0) + 1)
        callback({ cancel: true })
        return
      }
      callback({})
    })
  }

  const invalidateRules = (): void => {
    compiledDirty = true
  }

  return {
    applyProxyToSessions,
    applyBrowserIdentity,
    installAdblock,
    addOneShotHeaders,
    blockedTotal,
    blockedCounts,
    syncSubscriptions,
    invalidateRules
  }
}

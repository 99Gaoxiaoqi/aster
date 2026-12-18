/**
 * Preload for extension contexts (service workers and extension pages). It adds the Chrome APIs
 * Electron has no backend for - bookmarks, history, sessions, topSites, management - and routes their
 * calls to the main process, where Aster's own stores answer them.
 *
 * It is registered *before* electron-chrome-extensions' preload so APIs Electron has no backend for
 * exist before that preload freezes `chrome`. Electron's native permissions and sidePanel objects are
 * amended in place once more after that preload, because it installs its own wrappers over them.
 * `setupExtensionSupport` guarantees the order.
 *
 * `install` is deliberately self-contained. In an isolated context it is serialized into the main
 * world, so it may not close over anything from this file; the bridge arrives on
 * `globalThis.__asterCrxBridge` and is deleted as soon as it is read.
 */
import { contextBridge, ipcRenderer } from 'electron'

import { CRX_EVENT, CRX_INVOKE, type CrxEvent } from '../shared/extensions'

type Listener = (...args: unknown[]) => unknown

const listeners = new Map<string, Set<Listener>>()


// The frame registration runs in every tab subframe; only extension frames may see the bridge.
// A service worker preload has no window or Location global; its preload runs in the extension world.
const isServiceWorker = typeof window === 'undefined'
const extensionContext =
  isServiceWorker || (typeof location !== 'undefined' && location.protocol === 'chrome-extension:')

if (extensionContext) {
  ipcRenderer.on(CRX_EVENT, (_event, value: CrxEvent) => {
    const results: unknown[] = []
    for (const listener of listeners.get(value.name) ?? []) {
      try {
        results.push(listener(...value.args))
      } catch (error) {
        console.error(error)
      }
    }
    if (value.ack !== undefined && value.ack !== '') {
      void Promise.allSettled(results)
        .then(() => ipcRenderer.invoke(CRX_INVOKE, 'events.ack', [value.ack]))
        .catch(() => undefined)
    }
  })
}

interface Bridge {
  invoke: (method: string, args: unknown[]) => Promise<unknown>
  addListener: (name: string, listener: Listener) => void
  removeListener: (name: string, listener: Listener) => void
  hasListener: (name: string, listener: Listener) => boolean
}

const bridge: Bridge = {
  invoke: (method, args) => ipcRenderer.invoke(CRX_INVOKE, method, args) as Promise<unknown>,
  addListener: (name, listener) => {
    const set = listeners.get(name) ?? new Set<Listener>()
    set.add(listener)
    listeners.set(name, set)
  },
  removeListener: (name, listener) => {
    listeners.get(name)?.delete(listener)
  },
  hasListener: (name, listener) => listeners.get(name)?.has(listener) ?? false
}

interface MinimalChrome {
  runtime?: { id?: string; getManifest?: () => { permissions?: string[]; optional_permissions?: string[] } }
  [api: string]: unknown
}

/** Runs in the extension's main world. */
function install(): void {
  const scope = globalThis as unknown as {
    chrome?: MinimalChrome
    browser?: unknown
    __asterCrxBridge?: Bridge
  }
  const chrome = scope.chrome
  const bridge = scope.__asterCrxBridge
  try {
    delete scope.__asterCrxBridge
  } catch {
    // Non-configurable in some contexts; harmless, and the name is obscure on purpose.
  }
  if (chrome === undefined || chrome.runtime?.id === undefined || bridge === undefined) return
  const manifest = chrome.runtime.getManifest?.() ?? {}
  const permissions = [...(manifest.permissions ?? []), ...(manifest.optional_permissions ?? [])]

  // Chrome's `browser` namespace is `chrome` itself. Chromium's own `browser` here only has the APIs
  // Electron implements natively, so an extension that reads browser.bookmarks would find nothing.
  try {
    Object.defineProperty(scope as object, 'browser', {
      value: chrome,
      configurable: true,
      writable: true
    })
  } catch {
    // Not redefinable here; `chrome` still works.
  }

  const call =
    (method: string) =>
    (...args: unknown[]): unknown => {
      const callback = typeof args.at(-1) === 'function' ? (args.pop() as (value: unknown) => void) : null
      const answer = bridge.invoke(method, args).catch((error: Error) => {
        // Electron prefixes errors from ipcRenderer.invoke; Chrome surfaces the bare message.
        throw new Error(
          String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        )
      })
      if (callback === null) return answer
      answer.then(callback, (error: Error) => {
        console.error(error)
        callback(undefined)
      })
      return undefined
    }

  const event = (name: string) => ({
    addListener: (listener: Listener) => bridge.addListener(name, listener),
    removeListener: (listener: Listener) => bridge.removeListener(name, listener),
    hasListener: (listener: Listener) => bridge.hasListener(name, listener),
    hasListeners: () => true
  })

  const define = (name: string, value: unknown): void => {
    // Electron 39 ships native permissions and sidePanel objects on a frozen chrome, and
    // electron-chrome-extensions installs its own preload after ours. Amend the live objects in place so
    // Aster's prompted grants and docked host win; a missing property on a frozen chrome is skipped.
    const target = ((scope as { chrome?: MinimalChrome }).chrome ?? chrome) as Record<string, unknown>
    const existing = target[name]
    if (existing !== null && typeof existing === 'object' && value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        try {
          Object.defineProperty(existing, key, { value: item, enumerable: true, configurable: true, writable: true })
        } catch {
          try {
            ;(existing as Record<string, unknown>)[key] = item
          } catch {}
        }
      }
      return
    }
    try {
      Object.defineProperty(target, name, { value, enumerable: true, configurable: true, writable: true })
    } catch {}
  }

  if (
    permissions.includes('webRequest') &&
    (permissions.includes('webRequestAuthProvider') || permissions.includes('webRequestBlocking'))
  ) {
    const wrappers = new Map<Listener, Listener>()
    const onAuthRequired = {
      addListener: (listener: Listener) => {
        const wrapped: Listener = (details) => {
          const requestId = (details as { requestId?: unknown } | null)?.requestId
          if (typeof requestId !== 'string') return
          let answered = false
          const respond = (response: unknown): void => {
            if (answered) return
            answered = true
            void bridge.invoke('webRequest.authResponse', [requestId, response]).catch(() => undefined)
          }
          try {
            if (listener.length >= 2) {
              listener(details, respond)
              return
            }
            const value = listener(details)
            if (value !== null && typeof value === 'object' && typeof (value as Promise<unknown>).then === 'function') {
              void (value as Promise<unknown>).then(respond, () => respond(undefined))
            } else if (value !== undefined) respond(value)
          } catch {
            respond(undefined)
          }
        }
        wrappers.set(listener, wrapped)
        bridge.addListener('webRequest.onAuthRequired', wrapped)
      },
      removeListener: (listener: Listener) => {
        const wrapped = wrappers.get(listener)
        if (wrapped === undefined) return
        wrappers.delete(listener)
        bridge.removeListener('webRequest.onAuthRequired', wrapped)
      },
      hasListener: (listener: Listener) => wrappers.has(listener)
    }
    define('webRequest', { onAuthRequired })
  }

  if (permissions.includes('bookmarks')) {
    const methods = ['get', 'getChildren', 'getRecent', 'getTree', 'getSubTree', 'search', 'create', 'update', 'remove', 'removeTree', 'move']
    const events = ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportBegan', 'onImportEnded']
    define('bookmarks', {
      ...Object.fromEntries(methods.map((method) => [method, call(`bookmarks.${method}`)])),
      ...Object.fromEntries(events.map((name) => [name, event(`bookmarks.${name}`)])),
      MAX_WRITE_OPERATIONS_PER_HOUR: 1_000_000,
      MAX_SUSTAINED_WRITE_OPERATIONS_PER_MINUTE: 1_000_000,
      FolderType: { BOOKMARKS_BAR: 'bookmarks-bar', OTHER: 'other', MOBILE: 'mobile', MANAGED: 'managed' }
    })
  }

  if (permissions.includes('history')) {
    const methods = ['search', 'getVisits', 'addUrl', 'deleteUrl', 'deleteRange', 'deleteAll']
    define('history', {
      ...Object.fromEntries(methods.map((method) => [method, call(`history.${method}`)])),
      onVisited: event('history.onVisited'),
      onVisitRemoved: event('history.onVisitRemoved'),
      TransitionType: {
        LINK: 'link',
        TYPED: 'typed',
        AUTO_BOOKMARK: 'auto_bookmark',
        AUTO_SUBFRAME: 'auto_subframe',
        MANUAL_SUBFRAME: 'manual_subframe',
        GENERATED: 'generated',
        AUTO_TOPLEVEL: 'auto_toplevel',
        FORM_SUBMIT: 'form_submit',
        RELOAD: 'reload',
        KEYWORD: 'keyword',
        KEYWORD_GENERATED: 'keyword_generated'
      }
    })
  }

  if (permissions.includes('topSites')) define('topSites', { get: call('topSites.get') })

  if (permissions.includes('sessions')) {
    define('sessions', {
      getRecentlyClosed: call('sessions.getRecentlyClosed'),
      restore: call('sessions.restore'),
      getDevices: (...args: unknown[]) => {
        const callback = typeof args.at(-1) === 'function' ? (args.at(-1) as (value: unknown) => void) : null
        if (callback === null) return Promise.resolve([])
        callback([])
        return undefined
      },
      onChanged: event('sessions.onChanged'),
      MAX_SESSION_RESULTS: 25
    })
  }

  if (
    permissions.includes('declarativeNetRequest') ||
    permissions.includes('declarativeNetRequestWithHostAccess')
  ) {
    const methods = [
      'updateDynamicRules',
      'getDynamicRules',
      'updateSessionRules',
      'getSessionRules',
      'updateEnabledRulesets',
      'getEnabledRulesets',
      'updateStaticRules',
      'getDisabledRuleIds',
      'getAvailableStaticRuleCount',
      'isRegexSupported',
      'getMatchedRules',
      'setExtensionActionOptions'
    ]
    define('declarativeNetRequest', {
      ...Object.fromEntries(methods.map((method) => [method, call(`dnr.${method}`)])),
      onRuleMatchedDebug: event('dnr.onRuleMatchedDebug'),
      // Chrome's constants, as of the DNR version this build implements. An extension that budgets
      // against them gets the same numbers the manager enforces.
      MAX_NUMBER_OF_DYNAMIC_RULES: 30_000,
      MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 5_000,
      MAX_NUMBER_OF_SESSION_RULES: 5_000,
      MAX_NUMBER_OF_UNSAFE_SESSION_RULES: 5_000,
      MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES: 5_000,
      MAX_NUMBER_OF_ENABLED_STATIC_RULESETS: 50,
      MAX_NUMBER_OF_REGEX_RULES: 1_000,
      GUARANTEED_MINIMUM_STATIC_RULES: 30_000,
      GETMATCHEDRULES_QUOTA_INTERVAL: 10,
      MAX_GETMATCHEDRULES_CALLS_PER_INTERVAL: 20,
      RuleActionType: {
        BLOCK: 'block',
        REDIRECT: 'redirect',
        ALLOW: 'allow',
        UPGRADE_SCHEME: 'upgradeScheme',
        MODIFY_HEADERS: 'modifyHeaders',
        ALLOW_ALL_REQUESTS: 'allowAllRequests'
      },
      RequestMethod: {
        CONNECT: 'connect',
        DELETE: 'delete',
        GET: 'get',
        HEAD: 'head',
        OPTIONS: 'options',
        PATCH: 'patch',
        POST: 'post',
        PUT: 'put',
        OTHER: 'other'
      },
      ResourceType: {
        MAIN_FRAME: 'main_frame',
        SUB_FRAME: 'sub_frame',
        STYLESHEET: 'stylesheet',
        SCRIPT: 'script',
        IMAGE: 'image',
        FONT: 'font',
        OBJECT: 'object',
        XMLHTTPREQUEST: 'xmlhttprequest',
        PING: 'ping',
        CSP_REPORT: 'csp_report',
        MEDIA: 'media',
        WEBSOCKET: 'websocket',
        OTHER: 'other'
      },
      DomainType: { FIRST_PARTY: 'firstParty', THIRD_PARTY: 'thirdParty' },
      UnsupportedRegexReason: { SYNTAX_ERROR: 'syntaxError', MEMORY_LIMIT_EXCEEDED: 'memoryLimitExceeded' },
      HeaderOperation: { APPEND: 'append', SET: 'set', REMOVE: 'remove' }
    })
  }

  if (permissions.includes('management')) {
    define('management', {
      getAll: call('management.getAll'),
      get: call('management.get'),
      getSelf: call('management.getSelf'),
      setEnabled: call('management.setEnabled'),
      uninstall: call('management.uninstall'),
      getPermissionWarningsById: call('management.getPermissionWarningsById'),
      onInstalled: event('management.onInstalled'),
      onUninstalled: event('management.onUninstalled'),
      onEnabled: event('management.onEnabled'),
      onDisabled: event('management.onDisabled')
    })
  }

  if (permissions.includes('tabGroups')) {
    define('tabGroups', {
      get: call('tabGroups.get'),
      query: call('tabGroups.query'),
      update: call('tabGroups.update'),
      onCreated: event('tabGroups.onCreated'),
      onUpdated: event('tabGroups.onUpdated'),
      onRemoved: event('tabGroups.onRemoved'),
      onMoved: event('tabGroups.onMoved'),
      TAB_GROUP_ID_NONE: -1,
      // Chrome's enum: the key is the constant, the value is Chrome's string. Built from the value
      // list so the two spellings cannot drift apart in this file.
      Color: Object.fromEntries(
        [
          ['grey', 'GREY'], // colour-literal:ok grey a protocol value, not a surface
          ['blue', 'BLUE'], // colour-literal:ok blue a protocol value, not a surface
          ['red', 'RED'], // colour-literal:ok red a protocol value, not a surface
          ['yellow', 'YELLOW'], // colour-literal:ok yellow a protocol value, not a surface
          ['green', 'GREEN'], // colour-literal:ok green a protocol value, not a surface
          ['pink', 'PINK'], // colour-literal:ok pink a protocol value, not a surface
          ['purple', 'PURPLE'], // colour-literal:ok purple a protocol value, not a surface
          ['cyan', 'CYAN'],
          ['orange', 'ORANGE'] // colour-literal:ok orange a protocol value, not a surface
        ].map(([value, key]) => [key, value])
      )
    })
    // electron-chrome-extensions builds chrome.tabs by spreading what is there, so these additions
    // survive its definition. Grouping is gated on tabGroups, as in Chrome.
    const tabs = (chrome.tabs ?? {}) as Record<string, unknown>
    define('tabs', {
      ...tabs,
      group: call('tabs.group'),
      ungroup: call('tabs.ungroup'),
      TAB_ID_NONE: -1
    })
  }

  if (permissions.includes('proxy')) {
    define('proxy', {
      settings: {
        get: call('proxy.settings.get'),
        set: call('proxy.settings.set'),
        clear: call('proxy.settings.clear'),
        onChange: event('proxy.settings.onChange')
      },
      // No PAC-error source exists in this browser; the event exists so a listener can be added,
      // and it never fires rather than firing with an invented error.
      onProxyError: event('proxy.onProxyError')
    })
  }

  if (permissions.includes('downloads')) {
    define('downloads', {
      download: call('downloads.download'),
      search: call('downloads.search'),
      pause: call('downloads.pause'),
      resume: call('downloads.resume'),
      cancel: call('downloads.cancel'),
      removeFile: call('downloads.removeFile'),
      erase: call('downloads.erase'),
      open: call('downloads.open'),
      show: call('downloads.show'),
      showDefaultFolder: call('downloads.showDefaultFolder'),
      onCreated: event('downloads.onCreated'),
      onChanged: event('downloads.onChanged'),
      onErased: event('downloads.onErased'),
      onDeterminingFilename: event('downloads.onDeterminingFilename')
    })
  }

  if (permissions.includes('identity')) {
    define('identity', {
      getRedirectURL: (path = '') =>
        `https://${chrome.runtime?.id ?? ''}.chromiumapp.org/${String(path).replace(/^\/+/, '')}`,
      launchWebAuthFlow: call('identity.launchWebAuthFlow'),
      getAuthToken: call('identity.getAuthToken'),
      getProfileUserInfo: call('identity.getProfileUserInfo'),
      onSignInChanged: event('identity.onSignInChanged')
    })
  }

  if (permissions.includes('offscreen')) {
    define('offscreen', {
      createDocument: call('offscreen.createDocument'),
      closeDocument: call('offscreen.closeDocument'),
      hasDocument: call('offscreen.hasDocument'),
      Reason: {
        TESTING: 'TESTING',
        AUDIO_PLAYBACK: 'AUDIO_PLAYBACK',
        IFRAME_SCRIPTING: 'IFRAME_SCRIPTING',
        DOM_SCRAPING: 'DOM_SCRAPING',
        BLOBS: 'BLOBS',
        DOM_PARSER: 'DOM_PARSER',
        USER_MEDIA: 'USER_MEDIA',
        DISPLAY_MEDIA: 'DISPLAY_MEDIA',
        WEB_RTC: 'WEB_RTC',
        CLIPBOARD: 'CLIPBOARD',
        LOCAL_STORAGE: 'LOCAL_STORAGE',
        WORKERS: 'WORKERS',
        BATTERY_STATUS: 'BATTERY_STATUS',
        MATCH_MEDIA: 'MATCH_MEDIA',
        GEOLOCATION: 'GEOLOCATION'
      }
    })
  }

  // chrome.permissions: optional grants are persisted by main; request needs a user gesture.
  let permissionsValue: Record<string, unknown> | undefined
  {
    const activation = (globalThis as { navigator?: { userActivation?: object } }).navigator?.userActivation
    const isActive = activation
      ? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(activation), 'isActive')?.get
      : undefined
    const gesture = (): boolean => {
      try {
        return !!(activation && isActive?.call(activation))
      } catch {
        return false
      }
    }
    const request = call('permissions.request')
    permissionsValue = {
      getAll: call('permissions.getAll'),
      contains: call('permissions.contains'),
      remove: call('permissions.remove'),
      request: (asked: unknown, callback?: (granted: unknown) => void) => {
        const answer = request(asked, gesture())
        if (typeof callback !== 'function') return answer
        ;(answer as Promise<unknown>).then(callback, () => callback(undefined))
        return undefined
      },
      addHostAccessRequest: async () => undefined,
      removeHostAccessRequest: async () => undefined,
      onAdded: event('permissions.onAdded'),
      onRemoved: event('permissions.onRemoved')
    }
    define('permissions', permissionsValue)
  }

  let sidePanelValue: Record<string, unknown> | undefined
  if (permissions.includes('sidePanel')) {
    // Present when the manifest declares it; the host docks a WebContentsView on the right edge and
    // answers per-tab options, while a session without a host rejects with a clear reason.
    sidePanelValue = {
      setOptions: call('sidePanel.setOptions'),
      getOptions: call('sidePanel.getOptions'),
      setPanelBehavior: call('sidePanel.setPanelBehavior'),
      getPanelBehavior: call('sidePanel.getPanelBehavior'),
      open: call('sidePanel.open'),
      close: call('sidePanel.close')
    }
    define('sidePanel', sidePanelValue)
  }

  // chrome.privacy: this build does not let extensions change its privacy settings, so every setting
  // reports Chrome's `not_controllable` with a default value instead of the library's no-op stub (whose
  // callbacks never fired). Both the callback and the Promise forms resolve, as Chrome's do.
  let privacyValue: Record<string, unknown> | undefined
  if (permissions.includes('privacy')) {
    const setting = (defaultValue: boolean | string): Record<string, unknown> => {
      let value = defaultValue
      return {
        get(details?: unknown, callback?: (result: unknown) => void): unknown {
          const cb = typeof details === 'function' ? (details as (result: unknown) => void) : callback
          const result = { value, levelOfControl: 'not_controllable' }
          if (typeof cb === 'function') {
            cb(result)
            return undefined
          }
          return Promise.resolve(result)
        },
        set(details?: unknown, callback?: () => void): unknown {
          const cb = typeof details === 'function' ? (details as () => void) : callback
          if (typeof cb === 'function') {
            cb()
            return undefined
          }
          return Promise.resolve()
        },
        clear(details?: unknown, callback?: () => void): unknown {
          const cb = typeof details === 'function' ? (details as () => void) : callback
          value = defaultValue
          if (typeof cb === 'function') {
            cb()
            return undefined
          }
          return Promise.resolve()
        },
        onChange: {
          addListener: () => undefined,
          removeListener: () => undefined,
          hasListener: () => false,
          hasListeners: () => false
        }
      }
    }
    privacyValue = {
      network: {
        networkPredictionEnabled: setting(true),
        webRTCIPHandlingPolicy: setting('default')
      },
      services: {
        autofillAddressEnabled: setting(true),
        autofillCreditCardEnabled: setting(true),
        passwordSavingEnabled: setting(true)
      },
      websites: {
        hyperlinkAuditingEnabled: setting(true)
      }
    }
    define('privacy', privacyValue)
  }

  // electron-chrome-extensions installs its own preload after ours and wraps native permissions;
  // re-apply our answers on the live objects once all preloads have run.
  setTimeout(() => {
    if (permissionsValue !== undefined) define('permissions', permissionsValue)
    if (sidePanelValue !== undefined) define('sidePanel', sidePanelValue)
    if (privacyValue !== undefined) define('privacy', privacyValue)
  }, 0)

  if (permissions.includes('debugger')) {
    define('debugger', {
      attach: call('debugger.attach'),
      detach: call('debugger.detach'),
      sendCommand: call('debugger.sendCommand'),
      getTargets: call('debugger.getTargets'),
      onEvent: event('debugger.onEvent'),
      onDetach: event('debugger.onDetach')
    })
  }

  // chrome.runtime.getContexts (Chrome 116+) is mostly used to find offscreen documents. Electron's
  // own version cannot see the ones this browser creates, so the two lists are merged.
  const runtime = chrome.runtime as Record<string, unknown>
  const native =
    typeof runtime['getContexts'] === 'function'
      ? (runtime['getContexts'] as (filter: unknown) => Promise<Array<{ contextType: string }>>).bind(runtime)
      : null
  const ours = call('runtime.getContexts') as (filter: unknown) => Promise<Array<{ contextType: string }>>
  try {
    Object.defineProperty(runtime, 'getContexts', {
      configurable: true,
      writable: true,
      value: async (filter: unknown = {}, callback?: (contexts: unknown[]) => void) => {
        const base = native === null ? [] : await native(filter).catch(() => [])
        const result = [
          ...base.filter((context) => context.contextType !== 'OFFSCREEN_DOCUMENT'),
          ...(await ours(filter))
        ]
        callback?.(result)
        return result
      }
    })
    if (runtime['ContextType'] === undefined) {
      runtime['ContextType'] = {
        TAB: 'TAB',
        POPUP: 'POPUP',
        BACKGROUND: 'BACKGROUND',
        OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT',
        SIDE_PANEL: 'SIDE_PANEL',
        DEVELOPER_TOOLS: 'DEVELOPER_TOOLS'
      }
    }
  } catch {
    // runtime is frozen in this context; the native getContexts still works.
  }
}

// Sandboxed preloads say so through process.contextIsolated; a service worker runs without isolation.
if (extensionContext) {
  // Both frames and service-worker preloads are isolated in Electron 39; expose the bridge and run
  // install() in the extension's own world.
  contextBridge.exposeInMainWorld('__asterCrxBridge', bridge)
  contextBridge.executeInMainWorld({ func: install })
}

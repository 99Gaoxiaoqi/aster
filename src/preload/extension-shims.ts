/**
 * Preload for extension contexts (service workers and extension pages). It adds the Chrome APIs
 * Electron has no backend for - bookmarks, history, sessions, topSites, management - and routes their
 * calls to the main process, where Aster's own stores answer them.
 *
 * It must be registered *before* electron-chrome-extensions' preload: that one ends by freezing the
 * `chrome` object, and an API added to a frozen object does not exist. `setupExtensionSupport`
 * guarantees the order.
 *
 * `install` is deliberately self-contained. In an isolated context it is serialized into the main
 * world, so it may not close over anything from this file; the bridge arrives on
 * `globalThis.__asterCrxBridge` and is deleted as soon as it is read.
 */
import { contextBridge, ipcRenderer } from 'electron'

import { CRX_EVENT, CRX_INVOKE, type CrxEvent } from '../shared/extensions'

type Listener = (...args: unknown[]) => unknown

const listeners = new Map<string, Set<Listener>>()

ipcRenderer.on(CRX_EVENT, (_event, value: CrxEvent) => {
  for (const listener of listeners.get(value.name) ?? []) {
    try {
      listener(...value.args)
    } catch (error) {
      console.error(error)
    }
  }
})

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
  runtime?: { id?: string; getManifest?: () => { permissions?: string[] } }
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
  const permissions = chrome.runtime.getManifest?.().permissions ?? []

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
    Object.defineProperty(chrome, name, { value, enumerable: true, configurable: true, writable: true })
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
}

// Sandboxed preloads say so through process.contextIsolated; a service worker runs without isolation.
const processFlags: { contextIsolated?: boolean } = process as unknown as { contextIsolated?: boolean }
if (processFlags.contextIsolated === false) {
  // A service worker has no isolated world: this preload already runs where the extension does.
  // Isolation off means this preload and the extension share one global object; the name is ours.
  const globals = globalThis as unknown as { __asterCrxBridge?: Bridge }
  globals.__asterCrxBridge = bridge
  install()
} else {
  contextBridge.exposeInMainWorld('__asterCrxBridge', bridge)
  contextBridge.executeInMainWorld({ func: install })
}

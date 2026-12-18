/**
 * The extension contract: what the settings surface and the extension shims agree on.
 *
 * One file, because every one of these shapes crosses a process boundary (main ↔ shell, or main ↔
 * an extension's own context). A second hand-written copy of `InstalledExtension` in the renderer
 * would not be internally inconsistent - it would just disagree with reality the first time a field
 * is added, which is how the contract layer (shared/ipc.ts) came to exist.
 */

/** An extension as Chrome's `chrome://extensions` lists it: loaded or remembered, on or off. */
export interface InstalledExtension {
  id: string
  name: string
  version: string
  description: string
  /** Electron has no disabled state: "off" means unloaded, with its path remembered. */
  enabled: boolean
  /** Fixed to the toolbar, in `pinnedAt` order. */
  pinned: boolean
  pinnedAt?: number
  hasOptions: boolean
  /** Turned off (or never loaded), and its folder is gone: it has to be installed again. */
  missingFiles?: boolean
  /** Loaded from a folder of the user's (Load unpacked), and where that folder is. */
  unpacked?: { path: string }
  /** Installed into the Extensions folder by the store (or from a file), not loaded unpacked. */
  fromStore: boolean
}

/**
 * What an install asks before it happens: the extension's name, and what it may do.
 *
 * `permissions` are Chrome permission ids, not sentences: the sentence belongs to the interface
 * language, and the main process does not know which language the person reads. The renderer maps
 * each id through `PERMISSION_TEXT` (below); an id with no row is shown as itself rather than
 * dropped, so a new permission is visible before its translation exists.
 */
export interface ExtensionPrompt {
  id: string
  name: string
  version: string
  description: string
  permissions: string[]
  /** Host patterns as declared (`<all_urls>` or `https://example.com` style). Empty: no site access. */
  sites: string[]
  /** It replaces this version of an extension already installed. */
  replaces?: string
  /** An install prompt by default; a permission prompt asks for optional permissions only. */
  kind?: 'install' | 'permission'
  source: 'store' | 'folder' | 'file' | 'permission'
  /** Data URL of its icon, when a listing or a folder has one. */
  icon?: string
}

/**
 * What the settings surface reads in one call: whether extension support started at all, the list,
 * and any install waiting for an answer.
 *
 * `available: false` is not "no extensions": the library failed to start (a licence, a version, an
 * engine failure), and a list that simply looked empty would be a silent failure. `error` carries the
 * reason so the surface can show it.
 */
export interface ExtensionState {
  available: boolean
  error: string | null
  list: InstalledExtension[]
  prompt: ExtensionPrompt | null
  /** An install from the store that was allowed and has not finished yet. */
  installing: { id: string; name: string } | null
}

/**
 * Why an install did or did not happen. A code rather than an English sentence: the sentence is the
 * renderer's (`extension.install.*` in the catalogs), and the code is what a test can assert.
 */
export type ExtensionInstallCode =
  | 'added'
  | 'updated'
  | 'cancelled'
  | 'already'
  | 'missing-folder'
  | 'missing-files'
  | 'no-manifest'
  | 'bad-manifest'
  | 'no-version'
  | 'manifest-v2'
  | 'bad-package'
  | 'bad-signature'
  | 'failed'

export interface ExtensionResult {
  code: ExtensionInstallCode
  name?: string
  /** The system's own message for `failed` (a load error, a filesystem error). */
  detail?: string
}

/**
 * Chrome's install warnings, as data.
 *
 * The values are i18n keys, not sentences. Chrome's own list is the source of which permissions
 * warn; a permission missing from this table is not silent - the renderer shows its id.
 */
export const PERMISSION_TEXT: Record<string, string> = {
  bookmarks: 'extension.permission.bookmarks',
  clipboardRead: 'extension.permission.clipboardRead',
  clipboardWrite: 'extension.permission.clipboardWrite',
  contentSettings: 'extension.permission.contentSettings',
  debugger: 'extension.permission.debugger',
  declarativeNetRequest: 'extension.permission.declarativeNetRequest',
  declarativeNetRequestWithHostAccess: 'extension.permission.declarativeNetRequest',
  desktopCapture: 'extension.permission.desktopCapture',
  downloads: 'extension.permission.downloads',
  'downloads.open': 'extension.permission.downloadsOpen',
  geolocation: 'extension.permission.geolocation',
  history: 'extension.permission.history',
  management: 'extension.permission.management',
  nativeMessaging: 'extension.permission.nativeMessaging',
  notifications: 'extension.permission.notifications',
  pageCapture: 'extension.permission.pageCapture',
  privacy: 'extension.permission.privacy',
  proxy: 'extension.permission.proxy',
  readingList: 'extension.permission.readingList',
  sessions: 'extension.permission.sessions',
  tabCapture: 'extension.permission.tabCapture',
  tabs: 'extension.permission.tabs',
  topSites: 'extension.permission.topSites',
  tts: 'extension.permission.tts',
  webNavigation: 'extension.permission.webNavigation'
}

/** Host patterns that mean "every site"; Chrome folds them into one sentence. */
export const ALL_SITES = /^(<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*|file:\/\/\/\*)$/

/**
 * What site access amounts to, for a sentence: every site, or the hosts it names.
 *
 * No patterns and `<all_urls>` both mean "every site" here, which is not the same as "none": Chrome's
 * install bubble says "read your data on all websites" for a content script with `<all_urls>`, and an
 * extension with no host access at all is the only case that says nothing about sites.
 */
export const summarizeSites = (sites: readonly string[]): { all: boolean; hosts: string[] } => {
  const all = sites.length === 0 || sites.some((pattern) => ALL_SITES.test(pattern))
  const hosts = [
    ...new Set(
      sites.flatMap((pattern) => {
        const host = /^[^:]+:\/\/([^/]+)/.exec(pattern)?.[1]
        return host === undefined ? [] : [host.replace(/^\*\./, '')]
      })
    )
  ]
  return { all, hosts }
}

/**
 * The channel an extension's own context calls for the APIs Electron does not provide, and the
 * channel main uses to deliver its events back. Both are internal: no renderer exposes them.
 */
export const CRX_INVOKE = 'aster:crx:invoke'
export const CRX_EVENT = 'aster:crx:event'

export interface CrxEvent {
  name: string
  args: unknown[]
  /** Worker events carry an acknowledgement token; the preload reports it once listeners settle. */
  ack?: string
}

/**
 * The permission each shim method family needs. A list means either one is enough: Chrome grants the
 * same API through `declarativeNetRequest` and `declarativeNetRequestWithHostAccess`.
 * Main checks it again; the preload's gate is a convenience.
 */
export const METHOD_PERMISSION: Record<string, string | readonly string[]> = {
  'bookmarks.': 'bookmarks',
  'history.': 'history',
  'topSites.': 'topSites',
  'sessions.': 'sessions',
  'management.': 'management',
  'tabs.': 'tabGroups',
  'tabGroups.': 'tabGroups',
  'webRequest.': 'webRequest',
  'proxy.': 'proxy',
  'downloads.': 'downloads',
  'identity.': 'identity',
  'offscreen.': 'offscreen',
  'sidePanel.': 'sidePanel',
  'debugger.': 'debugger',
  'dnr.': ['declarativeNetRequest', 'declarativeNetRequestWithHostAccess']
}

// The three sources a BrowserManager is pointed at, held outside the class.
//
// These are not window state: they are the wiring that tells a window where its page content loads, which
// session a private window owns, and where its keys go. Moving them out is the first cut of the
// `browser-manager.ts` segmentation, and it is deliberately the smallest one - no caller changes, no
// interface, and every fallback stays where it was.
//
// The rule that keeps this small: **this module answers "was it set", nothing else.** Each getter returns
// what was set, or null. The fallback - the default session, the module-level `privateSessionFor()`, the
// module-level `shortcutBinder` - stays at the point of use, because those are module and Electron objects
// rather than window state. Pulling them in here would turn a move of state into a move of module
// topology, which is a different cut with a different risk.
let webSessionSource: (() => Electron.Session) | null = null
let privateSessionSource: (() => Electron.Session) | null = null
let shortcutBinderSetting: { attach: (contents: Electron.WebContents) => void } | null = null

/** Where this window's page content loads. Unset means the default session, decided at the point of use. */
export const webSessionFrom = (): (() => Electron.Session) | null => webSessionSource

/** The in-memory session a private window owns, chosen once before its first tab exists. */
export const privateSessionFrom = (): (() => Electron.Session) | null => privateSessionSource

/** This window's keyboard binder. Unset means the module-level fallback, decided at the point of use. */
export const shortcutBinderFrom = (): { attach: (contents: Electron.WebContents) => void } | null => shortcutBinderSetting

export const useWebSession = (source: () => Electron.Session): void => {
  webSessionSource = source
}

export const usePrivateSession = (source: () => Electron.Session): void => {
  privateSessionSource = source
}

export const useShortcutBinder = (binder: { attach: (contents: Electron.WebContents) => void } | null): void => {
  shortcutBinderSetting = binder
}

// The three sources one BrowserManager is pointed at, held outside the class but **per instance**.
//
// These are not window state: they are the wiring that tells a window where its page content loads, which
// session a private window owns, and where its keys go. Moving them out is the first cut of the
// `browser-manager.ts` segmentation, and it is deliberately the smallest one - no caller changes, no
// interface, and every fallback stays where it was.
//
// **A factory, not module state.** The first version of this file held the three values in module-level
// `let`s, which made them process-wide: with two windows open, whichever one configured itself last owned
// the shortcut binder and the private session for both. The field this replaced carried a comment saying
// exactly that - "A single module-level one would attach another window's keys" - and the change that moved
// it deleted the comment and then did the thing it warned about. Nothing caught it, because no test in this
// repository constructs two managers: `rg "new BrowserManager" src/ tests/` finds nothing, so under one
// window a module-level value and a per-instance value behave identically.
//
// That property is still not testable here, so it is guarded from the outside: `tests/sources.test.ts`
// asserts that this file declares no mutable state at module scope. It proves "the shape that made the bug
// possible is gone", not "two instances are isolated" - the latter needs a window and is written into
// `docs/verification-backlog.md` as a missing shape rather than as a verified fact.
//
// The rule that keeps this small: **it answers "was this set", nothing else.** Each getter returns what was
// set, or null. The fallback - the default session, the module-level `privateSessionFor()`, the module-level
// `shortcutBinder` - stays at the point of use, because those are module and Electron objects rather than
// window state. Pulling them in here would turn a move of state into a move of module topology.
export interface WindowSources {
  /** Where this window's page content loads. Unset means the default session, decided at the point of use. */
  webSessionFrom: () => (() => Electron.Session) | null
  /** The in-memory session a private window owns, chosen once before its first tab exists. */
  privateSessionFrom: () => (() => Electron.Session) | null
  /** This window's keyboard binder. Unset means the module-level fallback, decided at the point of use. */
  shortcutBinderFrom: () => { attach: (contents: Electron.WebContents) => void } | null
  useWebSession: (source: () => Electron.Session) => void
  usePrivateSession: (source: () => Electron.Session) => void
  useShortcutBinder: (binder: { attach: (contents: Electron.WebContents) => void } | null) => void
}

export const createSources = (): WindowSources => {
  let webSessionSource: (() => Electron.Session) | null = null
  let privateSessionSource: (() => Electron.Session) | null = null
  let shortcutBinderSetting: { attach: (contents: Electron.WebContents) => void } | null = null

  return {
    webSessionFrom: () => webSessionSource,
    privateSessionFrom: () => privateSessionSource,
    shortcutBinderFrom: () => shortcutBinderSetting,
    useWebSession: (source) => {
      webSessionSource = source
    },
    usePrivateSession: (source) => {
      privateSessionSource = source
    },
    useShortcutBinder: (binder) => {
      shortcutBinderSetting = binder
    }
  }
}

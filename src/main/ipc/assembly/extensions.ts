/**
 * The extensions IPC families, assembled in one place.
 *
 * The fifth of six subsystems (#114). Extensions and the ad blocker are one subsystem in practice:
 * both decide what a page is allowed to load and run, both are edited from the same settings surface,
 * and both report through a state shape the shell renders rather than through a bare boolean.
 *
 * What it takes from the root: `browser`, `browserFor` and `contextOfEvent` from the shared face.
 * `pageSession` and `defaultSession` are Electron sessions the root owns a single binding for; a
 * second `import { session } from 'electron'` here would be a second place that has to agree about
 * which session pages live in.
 */

import type { Session } from 'electron'

import type { AdblockStore } from '../../adblock-store'
import type { AdblockSubscriptions } from '../../adblock-subscriptions'
import type { ExtensionManager } from '../../extensions/manager'
import type { InstallTarget } from '../../extensions/install'
import type { ExtensionResult, ExtensionState } from '../../../shared/extensions'
import { registerAdblockIpc } from '../adblock'
import { registerExtensionsIpc } from '../extensions'
import type { RootServices } from '../root-services'

export interface ExtensionsDeps {
  /** The extension manager, read per call: a profile switch may rebuild it. */
  readonly extensions: () => ExtensionManager | null
  /** The browsing session extensions are attached to. */
  readonly pageSession: () => Session
  /** The split layout's web partition, or null when the shell's session holds the pages. */
  readonly webSessionPartition: () => string | null
  /** Identity-compared against `pageSession()` to decide whether a partition has to be named. */
  readonly defaultSession: Session
  /** The one state shape, produced by the root's prompt state machine. */
  readonly extensionState: () => ExtensionState
  /** Install results reach the surface through one reporter. */
  readonly reportExtensionResult: (result: ExtensionResult) => void
  /** Settles the install prompt for one extension. */
  readonly settleExtensionPrompt: (id: string, allowed: boolean) => void
  /** Resolves the window/profile an install belongs to and answers with the state it produced. */
  readonly extensionInstallTarget: (work: (target: InstallTarget) => Promise<ExtensionResult>) => Promise<ExtensionState>
  /** The rule store, read per call. */
  readonly adblock: () => AdblockStore | null
  /** The subscription lists, read per call. */
  readonly subscriptions: () => AdblockSubscriptions | null
  /** The sum over `blockedCounts`; the root's function, not a second loop. */
  readonly blockedTotal: () => number
  /** The run's per-tab block counts; a switch resets them. */
  readonly blockedCounts: Map<number, number>
  /** Pushes the enabled subscription lists into the blocker. */
  readonly syncSubscriptions: () => void
}

export function assembleExtensions(root: RootServices, deps: ExtensionsDeps): void {
  registerExtensionsIpc({
    extensions: deps.extensions,
    browser: () => root.browser,
    contextOfEvent: root.contextOfEvent,
    browserFor: root.browserFor,
    pageSession: deps.pageSession,
    webSessionPartition: deps.webSessionPartition,
    defaultSession: deps.defaultSession,
    extensionState: deps.extensionState,
    reportExtensionResult: deps.reportExtensionResult,
    settleExtensionPrompt: deps.settleExtensionPrompt,
    extensionInstallTarget: deps.extensionInstallTarget
  })
  registerAdblockIpc({
    adblock: deps.adblock,
    subscriptions: deps.subscriptions,
    blockedTotal: deps.blockedTotal,
    blockedCounts: deps.blockedCounts,
    syncSubscriptions: deps.syncSubscriptions
  })
}

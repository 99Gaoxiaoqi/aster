/**
 * `chrome.management`, lifted out of `shims.ts` whole (`#108` cut 6 of six, the last one).
 *
 * `management()` and its one event outlet `extensionsChanged()`, plus the `managed` snapshot they
 * share. Two visibility rows, both forced, neither a convenience: `management` went private ->
 * protected because `invoke` dispatches to it from the subclass, and `managed` went private ->
 * protected because `install()` still writes it at the end of the chain. `extensionsChanged` stays
 * public - `setup.ts` calls it from outside the class.
 *
 * The three cross-family outlets stayed behind on purpose. `bookmarksChanged`, `visited` and
 * `closedChanged` are the implementations of abstract members declared on the base classes, so they
 * live at the end of the chain and each family's chain runs through them; moving them would cut every
 * chain rather than shorten one file. `broadcast` and `sendToExtension` are the transport all of them
 * share and stayed for the same reason. So this cut adds no abstract member: the first one on the
 * chain that changes no contract.
 *
 * Scope, because it must not be overread: management has no cases in the 24-case snapshot at all, and
 * `invoke` plus this assembly layer have no runtime baseline because `shims.ts` imports `electron` at
 * module top.
 */
import { extensionInfo, managementEvents, type ManagedRow } from './management'
import { DebuggerShim } from './shims-debugger'
import type { Caller } from './shims-host'

/** The part of `ExtensionShims` that answers `chrome.management` and reports installed-set changes. */
export abstract class ManagementShim extends DebuggerShim {
  /** The management list as last broadcast, so the next change can say what changed. */
  protected managed: ManagedRow[] = []

  protected async management(caller: Caller, method: string, args: unknown[]): Promise<unknown> {
    const rows = this.host.manager.managedRows()
    switch (method) {
      case 'management.getAll':
        return rows.map(extensionInfo)
      case 'management.get': {
        const row = rows.find((candidate) => candidate.id === String(args[0]))
        if (row === undefined) throw new Error(`Failed to find extension with id ${String(args[0])}`)
        return extensionInfo(row)
      }
      case 'management.getSelf': {
        const row = rows.find((candidate) => candidate.id === caller.extensionId)
        if (row === undefined) throw new Error('Not an installed extension')
        return extensionInfo(row)
      }
      case 'management.setEnabled': {
        // Awaited before answering: a listener that asks what happened next must not see the old
        // state because the answer left before the load did.
        await this.host.manager.setEnabled(String(args[0]), Boolean(args[1]))
        this.extensionsChanged()
        return undefined
      }
      case 'management.uninstall':
        await this.host.manager.uninstall(String(args[0]))
        this.extensionsChanged()
        return undefined
      case 'management.getPermissionWarningsById':
        return []
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  /** A new extension state to tell `management` listeners about. */
  extensionsChanged(): void {
    const after = this.host.manager.managedRows()
    for (const event of managementEvents(this.managed, after)) {
      this.broadcast(event.name, event.args, 'management')
    }
    this.managed = after
  }
}

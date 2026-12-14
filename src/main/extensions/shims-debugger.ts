/**
 * `chrome.debugger`, lifted out of `shims.ts` whole (`#108` cut 5 of six).
 *
 * The two method bodies below are the ones `shims.ts` had, line for line. Exactly one visibility
 * keyword changed: `debugger` went `private` -> `protected`, because `invoke` dispatches to it from
 * the subclass. `debuggerContents` stayed `private` - nothing outside this section reached it - and
 * `tabStrip()` is inherited from `TabsGroupsProxyShim`, so it did not move again.
 *
 * One interface change, the reason this cut needs a new abstract member: `debugger.attach` reports
 * through `sendToExtension`, whose only implementation lives at the end of the chain on
 * `ExtensionShims` (it is shared with `broadcast` and `extensionsChanged`). A base class cannot call
 * a subclass's private method, so this file declares it `protected abstract` and the implementation
 * stays where it was - the same shape as `closedChanged` in cut 3.
 *
 * Scope, because it must not be overread: debugger has no cases in the 24-case snapshot at all, and
 * `invoke` plus this assembly layer have no runtime baseline because `shims.ts` imports `electron`
 * at module top.
 */
import { webContents as allWebContents, type WebContents } from 'electron'

import type { CrxEvent } from '../../shared/extensions'
import { DownloadsShim } from './shims-downloads'
import type { Caller } from './shims-host'

/** The part of `ExtensionShims` that answers `chrome.debugger`, and remembers who attached it. */
export abstract class DebuggerShim extends DownloadsShim {
  /** Which extension attached Electron's debugger to a tab, by tab webContents id. */
  private readonly debuggerOwners = new Map<number, string>()

  /** Implemented by `ExtensionShims`: the one path an event takes to an extension. */
  protected abstract sendToExtension(extensionId: string, event: CrxEvent): void

  // --- debugger -----------------------------------------------------------

  private debuggerContents(tabId: unknown): WebContents {
    const id = Number(tabId)
    const tab = this.tabStrip().forWebContents(id)
    if (tab === null) throw new Error(`No tab with id: ${id}.`)
    const contents = allWebContents.fromId(id)
    if (contents == null || contents.isDestroyed()) throw new Error(`No tab with id: ${id}.`)
    return contents
  }

  protected async debugger(caller: Caller, method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'debugger.getTargets': {
        const targets: Array<Record<string, unknown>> = []
        for (const contents of allWebContents.getAllWebContents()) {
          if (contents.isDestroyed() || contents.session !== this.host.session) continue
          if (this.host.tabs?.forWebContents(contents.id) == null) continue
          targets.push({
            id: contents.id,
            tabId: contents.id,
            type: 'page',
            title: contents.getTitle(),
            url: contents.getURL(),
            attached: contents.debugger.isAttached()
          })
        }
        return targets
      }
      case 'debugger.attach': {
        const target = (args[0] ?? {}) as { tabId?: number }
        const contents = this.debuggerContents(target.tabId)
        if (contents.debugger.isAttached()) {
          throw new Error(`Another debugger is already attached to the tab with id: ${contents.id}.`)
        }
        const version = typeof args[1] === 'string' ? args[1] : '1.3'
        contents.debugger.attach(version)
        this.debuggerOwners.set(contents.id, caller.extensionId)
        contents.debugger.on('message', (_event, methodName, params) => {
          this.sendToExtension(caller.extensionId, {
            name: 'debugger.onEvent',
            args: [{ tabId: contents.id, method: methodName, params }]
          })
        })
        contents.debugger.once('detach', (_event, reason) => {
          this.debuggerOwners.delete(contents.id)
          this.sendToExtension(caller.extensionId, {
            name: 'debugger.onDetach',
            args: [{ tabId: contents.id, reason }]
          })
        })
        return undefined
      }
      case 'debugger.detach': {
        const target = (args[0] ?? {}) as { tabId?: number }
        const contents = this.debuggerContents(target.tabId)
        const owner = this.debuggerOwners.get(contents.id)
        if (owner !== caller.extensionId) {
          throw new Error(`Debugger is not attached to the tab with id: ${contents.id}.`)
        }
        contents.debugger.detach()
        return undefined
      }
      case 'debugger.sendCommand': {
        const target = (args[0] ?? {}) as { tabId?: number }
        const contents = this.debuggerContents(target.tabId)
        if (this.debuggerOwners.get(contents.id) !== caller.extensionId) {
          throw new Error(`Debugger is not attached to the tab with id: ${contents.id}.`)
        }
        return contents.debugger.sendCommand(String(args[1]), (args[2] ?? {}) as Record<string, unknown>)
      }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }
}

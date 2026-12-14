/**
 * `chrome.identity`, `chrome.offscreen`, `chrome.runtime.getContexts` and `chrome.sessions`, lifted
 * out of `shims.ts` whole (`#108` cut 3 of six). The file is named after the first family in it, the
 * way `shims-bookmarks.ts` and `shims-tabs.ts` are named after theirs.
 *
 * Only the visibility keyword changed (`private` -> `protected`); every body line is the one
 * `shims.ts` had. Two things could not stay behind: the `OffscreenDocuments` instance is created here
 * now (only `offscreen.*` and `runtime.getContexts` read it), and `closedChanged` kept its old home on
 * `ExtensionShims` because `setup.ts` calls it - so it is declared abstract here instead of moving.
 *
 * Scope, said because it must not be overread: five of the twenty-four snapshot cases cover `sessions`
 * (`sessionIdFor`, `closedTabOf`, `closedTabOf.bad`, `recentlyClosed`, `recentlyClosed.hidden`), and
 * those test the pure functions these methods call - not the method bodies. identity, offscreen and
 * runtime have no cases at all; `invoke` and this assembly layer have no runtime baseline.
 */
import { OffscreenDocuments } from './offscreen'
import { closedTabOf, recentlyClosed } from './sessions'
import { TabsGroupsProxyShim } from './shims-tabs'
import type { Caller, ShimsHost } from './shims-host'
import { launchWebAuthFlow } from './web-auth'

/**
 * The part of `ExtensionShims` that answers identity, offscreen, runtime and sessions. It owns the
 * hidden-document registry, because `runtime.getContexts` is defined as a read of exactly that.
 */
export abstract class IdentityOffscreenRuntimeSessionsShim extends TabsGroupsProxyShim {
  protected readonly offscreen: OffscreenDocuments

  constructor(host: ShimsHost) {
    super(host)
    this.offscreen = new OffscreenDocuments(host.session)
  }

  /** Implemented by `ExtensionShims`; `sessions.restore` reports the close list changed. */
  protected abstract closedChanged(): void


  protected async identity(caller: Caller, method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'identity.launchWebAuthFlow':
        return launchWebAuthFlow(
          this.host.session,
          caller.extensionId,
          (args[0] ?? {}) as { url?: string; interactive?: boolean }
        )
      case 'identity.getAuthToken':
        // Chrome's token comes from its own Google OAuth client; this browser has none, and pretending
        // to mint one would hand the extension a value no Google service accepts.
        throw new Error('getAuthToken needs Chrome’s own sign-in; use launchWebAuthFlow instead')
      case 'identity.getProfileUserInfo':
        return { id: '', email: '' }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  protected offscreenApi(caller: Caller, method: string, args: unknown[]): unknown {
    switch (method) {
      case 'offscreen.createDocument': {
        const options = (args[0] ?? {}) as { url?: string }
        this.offscreen.create(caller.extensionId, String(options.url ?? ''))
        return undefined
      }
      case 'offscreen.closeDocument':
        this.offscreen.close(caller.extensionId)
        return undefined
      case 'offscreen.hasDocument':
        return this.offscreen.has(caller.extensionId)
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  protected runtime(caller: Caller, method: string, args: unknown[]): unknown {
    switch (method) {
      case 'runtime.getContexts':
        return this.offscreen.contexts(caller.extensionId)
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  /** Whether the caller may see closed tabs' addresses (Chrome: the tabs permission or host access). */
  protected seesUrls(caller: Caller): boolean {
    const permissions = caller.manifest.permissions ?? []
    if (permissions.includes('tabs')) return true
    return (caller.manifest.host_permissions ?? []).length > 0 || permissions.some((p) => p.includes('://'))
  }

  protected sessions(caller: Caller, method: string, args: unknown[]): unknown {
    switch (method) {
      case 'sessions.getRecentlyClosed':
        return recentlyClosed(this.host.closedTabs(), {
          maxResults: Number(args[0] ?? 25),
          showsUrl: () => this.seesUrls(caller)
        })
      case 'sessions.restore': {
        const sessionId = args[0] === undefined ? undefined : String(args[0])
        const closed = [...this.host.closedTabs()].sort((a, b) => b.closedAt - a.closedAt)
        const target = sessionId === undefined ? (closed[0] ?? null) : closedTabOf(sessionId)
        if (target === null) return undefined
        this.host.restoreClosed(target.url)
        this.closedChanged()
        return {
          lastModified: Math.floor(target.closedAt / 1000),
          tab: { sessionId: sessionId ?? '', url: target.url, title: target.title }
        }
      }
      case 'sessions.getDevices':
        return []
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }
}

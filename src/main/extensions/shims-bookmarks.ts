/**
 * `chrome.bookmarks` and `chrome.history`, lifted out of `shims.ts` whole (`#108` cut 1 of six).
 *
 * Why a base class and not free functions: the two method bodies below are the ones `shims.ts` had,
 * line for line, and `this.host` / `this.broadcast` / `this.bookmarksChanged` are how those lines
 * reach the app. Inheriting keeps `this` the same object, so the bodies could move without an edit;
 * the helpers they call are declared abstract here and implemented by `ExtensionShims`.
 *
 * Scope, because it must not be overread: the pure-function layer under these methods has a snapshot
 * (`tests/shims-baseline.test.ts`). `invoke` and this assembly layer have no runtime baseline -
 * `shims.ts` imports `electron` at module top, so nothing under `tests/` imports it.
 */
import type { Bookmark } from '../bookmark-store'

import {
  bookmarkId,
  chromeChildren,
  chromeNode,
  chromeTree,
  createBookmarkInput,
  isRootId,
  recentBookmarks,
  searchBookmarks,
  urlOfId
} from './bookmarks'
import { searchHistory, visitItems } from './history'
import type { ShimsHost } from './shims-host'

/**
 * The part of `ExtensionShims` that answers `chrome.bookmarks` and `chrome.history`. It owns nothing
 * but the host reference: the event helpers stay on `ExtensionShims`, because `broadcast` is one of
 * the two cross-cutting surfaces every family shares and no cut may move it.
 */
export abstract class BookmarksAndHistoryShim {
  protected readonly host: ShimsHost

  constructor(host: ShimsHost) {
    this.host = host
  }

  /** Implemented by `ExtensionShims`; the moved bodies call these exactly as they did in `shims.ts`. */
  protected abstract bookmarksChanged(before: readonly Bookmark[]): void
  protected abstract broadcast(name: string, args: unknown[], permission: string): void

  protected bookmarks(method: string, args: unknown[]): unknown {
    const all = this.host.bookmarks()
    switch (method) {
      case 'bookmarks.getTree':
        return [chromeTree(all)]
      case 'bookmarks.get': {
        const ids = Array.isArray(args[0]) ? (args[0] as string[]) : [String(args[0])]
        return ids.map((id) => {
          const node = chromeNode(all, id, id === '0')
          if (node === undefined) throw new Error("Can't find bookmark for id.")
          return node
        })
      }
      case 'bookmarks.getChildren': {
        const children = chromeChildren(all, String(args[0]))
        if (children === undefined) throw new Error("Can't find bookmark for id.")
        return children
      }
      case 'bookmarks.getRecent':
        return recentBookmarks(all, Number(args[0] ?? 0))
      case 'bookmarks.getSubTree': {
        const node = chromeNode(all, String(args[0]), true)
        if (node === undefined) throw new Error("Can't find bookmark for id.")
        return [node]
      }
      case 'bookmarks.search':
        return searchBookmarks(
          all,
          (args[0] ?? '') as string | { query?: string; url?: string; title?: string }
        )
      case 'bookmarks.create': {
        const details = (args[0] ?? {}) as { parentId?: string; title?: string; url?: string }
        const input = createBookmarkInput(details)
        if ('problem' in input) throw new Error(input.problem)
        // Chrome's create does not replace an existing bookmark for the same address: the existing
        // node stays where it is, keeps its title and dateAdded, and no onCreated fires. The store is
        // keyed by the exact url, so that is the identity checked here.
        const existing = all.find((bookmark) => bookmark.url === input.url)
        if (existing !== undefined) return chromeNode(all, bookmarkId(existing.url), false)
        const saved = this.host.addBookmark(input.url, input.title)
        if (saved === null) throw new Error('The bookmark could not be saved.')
        this.bookmarksChanged(all)
        return chromeNode(this.host.bookmarks(), bookmarkId(saved.url), false)
      }
      case 'bookmarks.update': {
        const id = String(args[0])
        const changes = (args[1] ?? {}) as { title?: string; url?: string }
        const url = urlOfId(id)
        if (url === null || isRootId(id)) throw new Error("Can't find bookmark for id.")
        if (changes.url !== undefined && changes.url !== url) {
          // The id is derived from the url, so a new address is a new node: remove and add, which is
          // what Chrome does for an address change, at the cost of the original addedAt.
          const existing = this.host.bookmarks().find((bookmark) => bookmark.url === url)
          if (existing === undefined) throw new Error("Can't find bookmark for id.")
          this.host.removeBookmark(url)
          this.host.addBookmark(changes.url, changes.title ?? existing.title)
          this.bookmarksChanged(all)
          return chromeNode(this.host.bookmarks(), bookmarkId(changes.url), false)
        }
        if (changes.title !== undefined) {
          const saved = this.host.renameBookmark(url, changes.title)
          if (saved === null) throw new Error("Can't find bookmark for id.")
          this.bookmarksChanged(all)
        }
        return chromeNode(this.host.bookmarks(), id, false)
      }
      case 'bookmarks.remove':
      case 'bookmarks.removeTree': {
        const id = String(args[0])
        const url = urlOfId(id)
        if (url === null || isRootId(id)) throw new Error("Can't find bookmark for id.")
        if (!this.host.removeBookmark(url)) throw new Error("Can't find bookmark for id.")
        this.bookmarksChanged(all)
        return undefined
      }
      case 'bookmarks.move':
        // Honest refusal: the store is one flat, newest-first list. A "move" that did nothing would
        // be reported as success by a sync extension that then trusts its own cache.
        throw new Error('chrome.bookmarks.move is not supported: Aster bookmarks have no folders.')
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  protected history(method: string, args: unknown[]): unknown {
    const visits = this.host.history()
    switch (method) {
      case 'history.search':
        return searchHistory(
          visits,
          (args[0] ?? {}) as { text?: string; startTime?: number; endTime?: number; maxResults?: number },
          Date.now()
        )
      case 'history.getVisits':
        return visitItems(visits, String((args[0] as { url?: string } | undefined)?.url ?? ''))
      case 'history.addUrl': {
        const url = String((args[0] as { url?: string } | undefined)?.url ?? '')
        if (!/^https?:/i.test(url)) throw new Error('Only http and https pages are recorded.')
        this.host.addVisit(url)
        this.broadcast(
          'history.onVisited',
          [{ id: `h_${Buffer.from(url, 'utf8').toString('base64url')}`, url, title: url, lastVisitTime: Date.now(), visitCount: 1, typedCount: 0 }],
          'history'
        )
        return undefined
      }
      case 'history.deleteUrl': {
        const url = String((args[0] as { url?: string } | undefined)?.url ?? '')
        this.host.removeVisits((visit) => visit.url === url)
        this.broadcast('history.onVisitRemoved', [{ allHistory: false, urls: [url] }], 'history')
        return undefined
      }
      case 'history.deleteRange': {
        const range = (args[0] ?? {}) as { startTime?: number; endTime?: number }
        const from = range.startTime ?? 0
        const to = range.endTime ?? Number.POSITIVE_INFINITY
        this.host.removeVisits((visit) => visit.visitedAt >= from && visit.visitedAt <= to)
        this.broadcast('history.onVisitRemoved', [{ allHistory: false, urls: this.host.history().map((visit) => visit.url) }], 'history')
        return undefined
      }
      case 'history.deleteAll':
        this.host.clearHistory()
        this.broadcast('history.onVisitRemoved', [{ allHistory: true }], 'history')
        return undefined
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }
}

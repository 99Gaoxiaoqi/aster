/**
 * The bookmarks IPC family: the six channels the bar, the manager page and undo use.
 *
 * Owns: `aster:bookmarks:*` - list, query, add, restore, remove, open.
 *
 * Does not own: what a bookmark is or how the file is shaped (`bookmark-store.ts`), which profile is
 * active, or how a write is made durable. Every write goes through `mutateBookmarks(activeProfileId(),
 * ...)` in the root, which is the one place that knows both - so this file passes that pair through
 * rather than re-deriving it.
 *
 * Two details that are easy to lose in a move, and are therefore written down here:
 *   add      also tells the shell, once, with a `ux` notice: the feedback is a mini bar under the
 *            address bar. The OS notification this used to fire interrupted whatever the person was
 *            doing and was invisible when the window was focused.
 *   restore  takes `unknown` and casts twice on purpose: the payload comes from a drag or from undo,
 *            and the store is the thing that validates it (`Number(index)` too - a string index from
 *            the renderer is not an error, it is a coercion the store already expects).
 *
 * Why these five fields come through the door: `currentStores`, `activeProfileId` and `mutateBookmarks`
 * are the composition root's profile wiring (a copy here would be a second source of truth for "which
 * profile"), `broadcast` is the shell's one channel, and `browserFor` resolves the sending window.
 *
 * Registration: called from inside `registerIpc()` where these six handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { BookmarkStore } from '../bookmark-store'
import type { BrowserManager } from '../browser-manager'

/** The slice of the root's `ProfileStores` this family reads. */
interface StoresSlice {
  bookmarks: BookmarkStore
}

export interface BookmarksIpcDeps {
  /** The active profile's stores, resolved per call. */
  currentStores: () => StoresSlice
  /** The active profile's id, read per call: a window can switch profiles while it is open. */
  activeProfileId: () => string
  /** The root's durable write: it loads the profile's store, applies `work`, and saves it. */
  mutateBookmarks: <T>(profileId: string, work: (store: BookmarkStore) => T) => T
  /** The shell's one broadcast channel. */
  broadcast: (event: unknown) => void
  /** The sending window's manager, for the tab `open` creates. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerBookmarksIpc(deps: BookmarksIpcDeps): void {
handleIpc('aster:bookmarks:list', ['shell'], () => deps.currentStores().bookmarks.list())
handleIpc('aster:bookmarks:query', ['shell'], (_event, text: string) => deps.currentStores().bookmarks.query(text))
handleIpc('aster:bookmarks:add', ['shell'], (_event, url: string, title: string) => {
  const saved = deps.mutateBookmarks(deps.activeProfileId(), (store) => store.add(url, title))
  // The shell owns the feedback: a mini bar under the address bar, which does not leave the
  // window. The OS notification this used to fire interrupted whatever the person was doing and
  // was invisible when the window was focused.
  if (saved !== null) {
    deps.broadcast({ type: 'ux', notice: { kind: 'bookmark-added', url: saved.url, title: saved.title, addedAt: saved.addedAt } })
  }
  return saved
})
handleIpc('aster:bookmarks:restore', ['shell'], (_event, bookmark: unknown, index: unknown) =>
  deps.mutateBookmarks(deps.activeProfileId(), (store) =>
    store.restore(bookmark as Parameters<BookmarkStore['restore']>[0], Number(index))
  )
)
handleIpc('aster:bookmarks:remove', ['shell'], (_event, url: string) =>
  deps.mutateBookmarks(deps.activeProfileId(), (store) => store.remove(url))
)
handleIpc('aster:bookmarks:open', ['shell'], (event) => deps.browserFor(event)?.createTab({ url: 'aster://bookmarks' }) ?? null)
}

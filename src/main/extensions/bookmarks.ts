/**
 * The browser's bookmarks, as `chrome.bookmarks` sees them.
 *
 * Chrome's tree has a root `0` holding three folders: the bookmarks bar `1`, other bookmarks `2`,
 * mobile bookmarks `3`. Aster's own store is one flat, newest-first list (a bookmark is the page the
 * user pressed Ctrl+D on, and there is no folder concept yet), so every link lives under "other
 * bookmarks". That is a real difference from Chrome and it is visible: an extension that walks the
 * tree sees no bar. It is stated here rather than pretended away, because the alternative - inventing
 * folders nobody can see in Aster - would be a second bookmark model to keep in sync.
 *
 * Ids: a link's id is derived from its url and decodes back to it, so an extension can hold an id
 * across restarts and reads (Chrome's are stable too). Folders keep Chrome's own ids.
 */
import type { Bookmark } from '../bookmark-store'

export const ROOT_ID = '0'
export const BAR_ID = '1'
export const OTHER_ID = '2'
export const MOBILE_ID = '3'

const ROOT_IDS = [ROOT_ID, BAR_ID, OTHER_ID, MOBILE_ID] as const

export interface ChromeBookmarkNode {
  id: string
  parentId?: string
  index?: number
  title: string
  url?: string
  dateAdded: number
  syncing: boolean
  folderType?: 'bookmarks-bar' | 'other' | 'mobile'
  children?: ChromeBookmarkNode[]
}

export interface BookmarkEvent {
  name: 'bookmarks.onCreated' | 'bookmarks.onRemoved' | 'bookmarks.onChanged'
  args: unknown[]
}

/** A link's id, and back. `u_` marks it as a link rather than one of the four folders. */
export const bookmarkId = (url: string): string => `u_${Buffer.from(url, 'utf8').toString('base64url')}`

export const urlOfId = (id: string): string | null => {
  if (!id.startsWith('u_')) return null
  try {
    const url = Buffer.from(id.slice(2), 'base64url').toString('utf8')
    return url === '' ? null : url
  } catch {
    return null
  }
}

const link = (bookmark: Bookmark, index: number): ChromeBookmarkNode => ({
  id: bookmarkId(bookmark.url),
  parentId: OTHER_ID,
  index,
  title: bookmark.title,
  url: bookmark.url,
  dateAdded: bookmark.addedAt,
  syncing: false
})

const OTHER_FOLDER = {
  id: OTHER_ID,
  parentId: ROOT_ID,
  index: 1,
  title: 'Other bookmarks',
  dateAdded: 0,
  syncing: false,
  folderType: 'other' as const
}

/** chrome.bookmarks.getTree's root, everything under it. */
export const chromeTree = (bookmarks: readonly Bookmark[]): ChromeBookmarkNode => ({
  id: ROOT_ID,
  title: '',
  dateAdded: 0,
  syncing: false,
  children: [
    { id: BAR_ID, parentId: ROOT_ID, index: 0, title: 'Bookmarks bar', dateAdded: 0, syncing: false, folderType: 'bookmarks-bar' },
    {
      ...OTHER_FOLDER,
      children: bookmarks.map((bookmark, index) => link(bookmark, index))
    },
    { id: MOBILE_ID, parentId: ROOT_ID, index: 2, title: 'Mobile bookmarks', dateAdded: 0, syncing: false, folderType: 'mobile' }
  ]
})

/**
 * One node as Chrome's, `deep` including what is inside a folder. Undefined for an id that names
 * nothing - an extension asking about a bookmark that was removed gets that answer, not a throw.
 */
export const chromeNode = (
  bookmarks: readonly Bookmark[],
  id: string,
  deep = false
): ChromeBookmarkNode | undefined => {
  if (id === ROOT_ID) {
    const root = chromeTree(bookmarks)
    return deep ? root : { id: ROOT_ID, title: '', dateAdded: 0, syncing: false }
  }
  if (id === BAR_ID || id === MOBILE_ID) {
    const folder = chromeTree(bookmarks).children?.find((node) => node.id === id)
    if (folder === undefined) return undefined
    if (deep) return folder
    const { children: _children, ...flat } = folder
    return flat
  }
  if (id === OTHER_ID) {
    const folder = { ...OTHER_FOLDER, children: bookmarks.map((bookmark, index) => link(bookmark, index)) }
    if (deep) return folder
    const { children: _children, ...flat } = folder
    return flat
  }
  const url = urlOfId(id)
  if (url === null) return undefined
  const index = bookmarks.findIndex((bookmark) => bookmark.url === url)
  return index < 0 ? undefined : link(bookmarks[index]!, index)
}

/** chrome.bookmarks.getChildren: a folder's direct children. `undefined` when the id names no folder. */
export const chromeChildren = (
  bookmarks: readonly Bookmark[],
  id: string
): ChromeBookmarkNode[] | undefined => {
  if (id === ROOT_ID) {
    return [
      { id: BAR_ID, parentId: ROOT_ID, index: 0, title: 'Bookmarks bar', dateAdded: 0, syncing: false },
      { ...OTHER_FOLDER },
      { id: MOBILE_ID, parentId: ROOT_ID, index: 2, title: 'Mobile bookmarks', dateAdded: 0, syncing: false }
    ]
  }
  if (id === OTHER_ID) return bookmarks.map((bookmark, index) => link(bookmark, index))
  if (id === BAR_ID || id === MOBILE_ID) return []
  return undefined
}

export type BookmarkQuery = string | { query?: string; url?: string; title?: string }

const canonical = (url: string): string => {
  try {
    return new URL(url).href
  } catch {
    return url
  }
}

/**
 * chrome.bookmarks.search: links whose title or address holds every word of `query` (any case),
 * whose address is `url` and whose title is `title`, those given. Nothing for an empty query.
 */
export const searchBookmarks = (
  bookmarks: readonly Bookmark[],
  query: BookmarkQuery
): ChromeBookmarkNode[] => {
  const conditions = typeof query === 'string' ? { query } : (query ?? {})
  const words = (conditions.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0 && conditions.url === undefined && conditions.title === undefined) return []
  const url = conditions.url === undefined ? undefined : canonical(conditions.url)
  const out: ChromeBookmarkNode[] = []
  bookmarks.forEach((bookmark, index) => {
    const text = `${bookmark.title}\n${bookmark.url}`.toLowerCase()
    if (!words.every((word) => text.includes(word))) return
    if (url !== undefined && canonical(bookmark.url) !== url) return
    if (conditions.title !== undefined && bookmark.title !== conditions.title) return
    out.push(link(bookmark, index))
  })
  return out
}

/** chrome.bookmarks.getRecent: the `count` links added last, newest first. */
export const recentBookmarks = (bookmarks: readonly Bookmark[], count: number): ChromeBookmarkNode[] =>
  bookmarks
    .map((bookmark, index) => ({ bookmark, index }))
    .sort((a, b) => b.bookmark.addedAt - a.bookmark.addedAt)
    .slice(0, Math.max(0, count))
    .map(({ bookmark, index }) => link(bookmark, index))

/**
 * The chrome.bookmarks events that take `before` to `after`, whoever changed it: a link that went
 * (onRemoved, with the index it had), one that came (onCreated), one renamed or readdressed
 * (onChanged). The model has no folders and no move verb of its own, so onMoved is never emitted;
 * order changes are reported as changed only when addedAt is rewritten, which `add` does not do.
 */
export const bookmarkEvents = (
  before: readonly Bookmark[],
  after: readonly Bookmark[]
): BookmarkEvent[] => {
  const was = new Map(before.map((bookmark, index) => [bookmark.url, { bookmark, index }]))
  const isNow = new Set(after.map((bookmark) => bookmark.url))
  const events: BookmarkEvent[] = []
  for (const [url, { index }] of was) {
    if (isNow.has(url)) continue
    events.push({
      name: 'bookmarks.onRemoved',
      args: [bookmarkId(url), { parentId: OTHER_ID, index, node: chromeNode(before, bookmarkId(url), true) }]
    })
  }
  after.forEach((bookmark, index) => {
    const node = link(bookmark, index)
    const old = was.get(bookmark.url)
    if (old === undefined) {
      events.push({ name: 'bookmarks.onCreated', args: [node.id, node] })
      return
    }
    if (old.bookmark.title !== bookmark.title) {
      events.push({ name: 'bookmarks.onChanged', args: [node.id, { title: bookmark.title }] })
    }
  })
  return events
}

/** Whether an id is one of the four folders, which no extension may edit or remove. */
export const isRootId = (id: string): boolean => (ROOT_IDS as readonly string[]).includes(id)

/**
 * A `create` call as the store's own input. Folders are refused: the model has none, and pretending
 * a folder was created would leave a node that no read ever returns.
 *
 * The parent is checked against the one folder links can live in; Chrome's default ("other") is what
 * an omitted parentId means there too.
 */
export const createBookmarkInput = (
  details: { parentId?: string; title?: string; url?: string }
): { url: string; title: string } | { problem: string } => {
  const parent = details.parentId ?? OTHER_ID
  if (parent !== OTHER_ID) return { problem: `Bookmark folders are not supported (parentId ${parent}).` }
  if (details.url === undefined) return { problem: 'A bookmark needs a url; bookmark folders are not supported.' }
  try {
    new URL(details.url)
  } catch {
    return { problem: 'Invalid URL.' }
  }
  return { url: details.url, title: details.title ?? '' }
}

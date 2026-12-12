/**
 * `aster://bookmarks` - the bookmarks page, including its destructive `?action=remove` link.
 *
 * Read at request time, not at startup: the page is generated on every visit, so a bookmark added in
 * another tab is already there when this one is opened. The page writes
 * `?action=remove&url=...` links, so the route has to read both halves - a link nobody reads is a
 * button that does nothing, and it looks exactly like a working one until someone presses it.
 */

import { BOOKMARKS_CSS, renderBookmarksPage } from '../../bookmarks-page'
import { pageCopy } from '../../../shared/page-copy'
import type { AsterPageDeps } from '../types'

export function bookmarksPage(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  // Read at request time, not at startup: the page is generated on every visit, so a bookmark
  // added in another tab is already there when this one is opened.
  // The page writes `?action=remove&url=...` links, so the route has to read both halves.
  // A link nobody reads is a button that does nothing, and it looks exactly like a working
  // one until the day someone presses it.
  const action = url.searchParams.get('action')
  const profileId = deps.activeProfileId()
  const bookmarkStore = deps.storesFor(profileId).bookmarks
  let notice = url.searchParams.get('notice') ?? ''
  if (action === 'remove' && url.searchParams.get('confirm') === 'yes') {
    const target = url.searchParams.get('url') ?? ''
    const rows = bookmarkStore.list()
    const index = rows.findIndex((entry) => entry.url === target)
    const existing = index >= 0 ? rows[index] : undefined
    const removed = deps.mutateBookmarks(profileId, (store) => store.remove(target))
    notice = removed ? pageCopy(deps.pageLanguage()).bookmarks.noticeRemoved : pageCopy(deps.pageLanguage()).bookmarks.noticeNotFound
    // The page cannot show an undo: it is a generated document with no bridge. Main tells the
    // shell, which owns the one toast slot and restores the row when it is pressed - with the time
    // and list position it had, because an undo is not a new save.
    if (removed && existing !== undefined) {
      deps.broadcast({
        type: 'ux',
        notice: {
          kind: 'bookmark-removed',
          url: existing.url,
          title: existing.title,
          addedAt: existing.addedAt,
          index
        }
      })
    }
  }
  const query = url.searchParams.get('q') ?? ''
  const html = renderBookmarksPage({
    bookmarks: bookmarkStore.query(query),
    notice,
    query,
    escape: (value) =>
      value.replace(/[&<>"']/g, (char) => {
        const map: Record<string, string> = {
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;'
        }
        return map[char] ?? char
      }),
    style: deps.pageTokens(deps.pageFontScale()) + BOOKMARKS_CSS,
    lang: deps.pageLanguage(),
    iconFor: (url) => deps.favicons()?.urlFor(url) ?? null
  })
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  })
}

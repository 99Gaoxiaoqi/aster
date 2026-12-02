/**
 * The bookmarks page, as a string function.
 *
 * `aster://bookmarks` is a **real page**, not a DOM panel: it is created through `tabs:create` like
 * `aster://history`, which is what keeps it out of the layer problem the modals had (a DOM overlay
 * drawn under the `WebContentsView` is invisible; a page in its own tab cannot be).
 *
 * The two things this needs from its caller are injected rather than imported:
 *
 *   `escape` - `index.ts` already has the only copy of the html escaper. A second copy here would be
 *              the third "same fact, two implementations" of the day, and the parity check would not
 *              see it because it reads stylesheets, not functions.
 *   `style`  - the palette block the other inline pages use. Passing it in is what keeps this page
 *              inside the existing `inline-theme-parity` check: there are two `<style>` blocks in the
 *              app, and this one borrows the shared block instead of becoming a third copy that can
 *              drift silently.
 *
 * The page is rendered on the main side and re-requested by navigation, exactly like history: a
 * removal is a link to `?action=remove&url=...`, and the server answers with the updated list. No
 * script, so nothing runs in a page that also renders user-supplied text.
 */
import type { Bookmark } from './bookmark-store'

export type Escape = (value: string) => string

export interface BookmarksPageOptions {
  bookmarks: readonly Bookmark[]
  /** Whatever the page should say about the last action, already plain text. */
  notice: string
  /** What the search box currently holds. Empty means "no filter". */
  query?: string
  escape: Escape
  /** The shared `:root { ... }` block plus any page-agnostic rules, injected by the caller. */
  style: string
}

/**
 * A link that deletes one bookmark.
 *
 * The url goes in the query string, so it must survive `encodeURIComponent` and then be escaped again
 * for the html attribute - two different encodings for two different readers, and skipping either one
 * is how a url with `&` silently deletes the wrong row.
 */
const removeHref = (url: string, escape: Escape): string => '?action=remove&url=' + escape(encodeURIComponent(url))

const row = (bookmark: Bookmark, escape: Escape): string => `
      <li class="row">
        <a class="open" href="${escape(bookmark.url)}">
          <strong>${escape(bookmark.title)}</strong>
          <span>${escape(bookmark.url)}</span>
        </a>
        <a class="remove" href="${removeHref(bookmark.url, escape)}" aria-label="Remove bookmark">Remove</a>
      </li>`

export const renderBookmarksPage = ({ bookmarks, notice, query = '', escape, style }: BookmarksPageOptions): string => {
  const rows = bookmarks.map((bookmark) => row(bookmark, escape)).join('')
  const filtered = query.trim() !== ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bookmarks</title>
<style>${style}</style>
</head>
<body>
  <main>
    <header>
      <h1>Bookmarks</h1>
      <form class="search" method="get">
        <input aria-label="Search bookmarks" name="q" placeholder="Search bookmarks" type="search" value="${escape(query)}">
        <button type="submit">Search</button>
      </form>
      <p class="summary">${bookmarks.length} saved${notice === '' ? '' : ' - ' + escape(notice)}</p>
    </header>
    ${
      bookmarks.length === 0
        ? filtered
          ? '<p class="empty">Nothing matches that search. <a href="aster://bookmarks">Show all</a></p>'
          : '<p class="empty">Nothing saved yet. Press Ctrl+D on a page to keep it here.</p>'
        : `<ul class="items">${rows}
    </ul>`
    }
  </main>
</body>
</html>`
}

/**
 * Page rules for the bookmark list, using **only** variables the caller defined.
 *
 * No hex literal appears here on purpose: the app has exactly two `<style>` blocks, both checked against
 * `styles.css` by `inline-theme-parity`, and the cheapest way to break that check is to add a third copy
 * of the palette that nobody remembers to update. The test below asserts the absence of literals, so
 * adding one has to be a deliberate act with a failing check attached.
 */
export const BOOKMARKS_CSS = `
  .search { display: flex; gap: 8px; margin: 0 0 12px; }
  .search input { flex: 1; min-width: 0; height: 34px; padding: 0 10px; border: 1px solid var(--border);
                  border-radius: 8px; background: var(--surface); color: var(--ink); font-size: 13px; }
  .search button { height: 34px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px;
                   background: var(--surface); color: var(--ink); font-size: 13px; cursor: pointer; }
  .summary { margin: 0 0 18px; color: var(--ink-muted); font-size: 13px; }
  .items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--border);
         border-radius: 8px; background: var(--surface); }
  .row .open { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px;
               color: inherit; text-decoration: none; }
  .row .open strong { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis;
                      white-space: nowrap; }
  .row .open span { color: var(--ink-faint); font-size: 12px; overflow: hidden; text-overflow: ellipsis;
                    white-space: nowrap; }
  .row .remove { color: var(--danger-text); font-size: 12px; text-decoration: none; }
  .empty { color: var(--ink-muted); font-size: 14px; }
`

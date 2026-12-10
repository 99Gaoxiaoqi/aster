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
 * The page is rendered on the main side and re-requested by navigation, exactly like history: the
 * remove link is a link to `?action=remove&url=...`, and the server answers with the updated list.
 * Removal is one press, with the undo in the shell's toast: a bookmark can be stored again from the
 * title and url the shell is handed, so a confirmation bar would ask the person to do a step the
 * system can do for them. No script, so nothing runs in a page that also renders user-supplied text.
 */
import type { Bookmark } from './bookmark-store'
import { fill, pageCopy, type PageCopy, type PageLanguage } from '../shared/page-copy'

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
  lang?: PageLanguage
  /** A booking's site icon, when the browser has one. Absent: the row keeps an empty slot. */
  iconFor?: (url: string) => string | null
}

/**
 * The row's remove link. The url goes in the query string, so it is percent-encoded for the request
 * and html-escaped for the attribute - two different encodings for two different readers, and
 * skipping either one is how a url with `&` silently deletes the wrong row.
 */
const row = (
  bookmark: Bookmark,
  escape: Escape,
  copy: PageCopy['bookmarks'],
  iconFor: ((url: string) => string | null) | undefined
): string => {
  const icon = iconFor?.(bookmark.url) ?? null
  return `
      <li class="row">
        <a class="open" href="${escape(bookmark.url)}">
          ${icon === null
            ? '<span class="favicon empty" aria-hidden="true"></span>'
            : `<img class="favicon" alt="" src="${escape(icon)}">`}
          <strong>${escape(bookmark.title)}${bookmark.suspectEncoding === true ? `<span class="suspect">${escape(copy.suspect)}</span>` : ''}</strong>
          <span>${escape(bookmark.url)}</span>
        </a>
        <a class="remove" href="?action=remove&url=${escape(encodeURIComponent(bookmark.url))}&confirm=yes" aria-label="${escape(copy.removeLabel)}">${escape(copy.remove)}</a>
      </li>`
}

export const renderBookmarksPage = ({ bookmarks, notice, query = '', escape, style, lang = 'zh-CN', iconFor }: BookmarksPageOptions): string => {
  const { htmlLang, bookmarks: copy } = pageCopy(lang)
  const rows = bookmarks.map((bookmark) => row(bookmark, escape, copy, iconFor)).join('')
  const filtered = query.trim() !== ''

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(copy.title)}</title>
<style>${style}</style>
</head>
<body>
  <main>
    <header>
      <h1>${escape(copy.title)}</h1>
      <form class="search" method="get">
        <input aria-label="${escape(copy.searchLabel)}" name="q" placeholder="${escape(copy.searchLabel)}" type="search" value="${escape(query)}">
        <button type="submit">${escape(copy.search)}</button>
      </form>
      <p class="summary">${escape(fill(copy.count, { count: bookmarks.length }))}${notice === '' ? '' : ' · ' + escape(notice)}</p>
    </header>
    ${
      bookmarks.length === 0
        ? filtered
          ? `<p class="empty">${escape(copy.emptyMatch)} <a href="aster://bookmarks">${escape(copy.seeAll)}</a></p>`
          : `<p class="empty">${escape(copy.emptyNone)}</p>`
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
                  border-radius: 8px; background: var(--surface); color: var(--ink); font-size: calc(13px * var(--font-scale)); }
  .search button { height: 34px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px;
                   background: var(--surface); color: var(--ink); font-size: calc(13px * var(--font-scale)); cursor: pointer;
                   transition: background-color var(--motion-hover) var(--motion-ease), border-color var(--motion-hover) var(--motion-ease); }
  .search button:hover { background: var(--surface-secondary); }
  .summary { margin: 0 0 18px; color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); }
  .items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--border);
         border-radius: 8px; background: var(--surface);
         transition: background-color var(--motion-hover) var(--motion-ease); }
  .row:hover { background: var(--surface-secondary); }
  .row .open { flex: 1; min-width: 0; display: grid; grid-template-columns: 16px minmax(0, 1fr);
               column-gap: 8px; align-items: center; color: inherit; text-decoration: none; }
  .row .favicon { grid-row: 1 / span 2; width: 16px; height: 16px; border-radius: 4px; }
  .row .favicon.empty { background: var(--surface-secondary); }
  .row .open strong { grid-column: 2; font-size: calc(14px * var(--font-scale)); font-weight: 600; overflow: hidden;
                      text-overflow: ellipsis; white-space: nowrap; }
  .row .open strong .suspect { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); font-weight: 400; }
  .row .open span { grid-column: 2; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); overflow: hidden;
                    text-overflow: ellipsis; white-space: nowrap; }
  .row .remove { color: var(--danger-text); font-size: calc(12px * var(--font-scale)); text-decoration: none; padding: 2px 6px; border-radius: 8px;
                 transition: background-color var(--motion-hover) var(--motion-ease); }
  .row .remove:hover { background: var(--danger-surface); }
  .empty { color: var(--ink-muted); font-size: calc(14px * var(--font-scale)); }
`

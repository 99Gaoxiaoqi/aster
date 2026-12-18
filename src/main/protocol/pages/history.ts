/**
 * `aster://history` - the history page.
 *
 * The page reads a profile's visits, groups them by day, and renders delete/clear links. Two things it
 * does on GET are writes (a confirmed delete, a confirmed clear) - that is the page's contract, not an
 * accident: the row and the button are links so the page works with no script.
 *
 * What it takes from the root is a narrow face: the language and scale, the active profile and its
 * stores, the display merge (`historyListRows` - the same rows the renderer lists), the favicons, and
 * one escaper. It never sees the settings store, the activity runtime, or the composition root.
 */

import type { PageLanguage } from '../../../shared/page-copy'
import { pageCopy, fill } from '../../../shared/page-copy'
import type { HistoryListRow } from '../../history-import'
import { cleanedStore, type CleanedStore } from '../../cleaned-store'
import { historySummary } from '../../history-summary'
import { pageTokens } from '../page-tokens'
import type { AsterPageDeps } from '../types'

/** The part of a profile's history store this page reads and writes. */
interface HistoryStoreSlice {
  delete(id: string): boolean
  list(options: { limit: number }): Array<{ id: string; title: string; url: string; visitedAt: number }>
  clear(): void
}

export interface HistoryPageDeps {
  /** The language the page is drawn in. */
  pageLanguage: () => PageLanguage
  /** The appearance font scale, from the settings store. */
  pageFontScale: () => number
  /** The active profile's id, read per request. */
  activeProfileId: () => string
  /** A profile's stores; only `history` is read. */
  storesFor: (profileId: string) => { history: HistoryStoreSlice }
  /** The display merge: the live store plus imported visits, deduplicated for display. */
  historyListRows: (
    options: { query?: string; limit?: number },
    profileId: string
  ) => {
    rows: HistoryListRow[]
    total: number
    problems: readonly string[]
  }
  /** Site icons, or null before the app is ready. */
  favicons: () => { urlFor(url: string): string | null } | null
  /** The one HTML escaper the root uses. */
  escapeHtml: (value: string) => string
  /** Recently cleaned tabs, when the store has been configured. */
  cleaned?: Pick<CleanedStore, 'list' | 'take' | 'remove' | 'clear'> | null
}

export function historyPage(url: URL, deps: HistoryPageDeps): string {
  const lang = deps.pageLanguage()
  const { htmlLang, locale, history: copy } = pageCopy(lang)
  const profileId = deps.activeProfileId()
  const historyStore = deps.storesFor(profileId).history
  const query = url.searchParams.get('q') ?? ''
  const action = url.searchParams.get('action')
  let notice = ''
  let cleanedNotice = ''
  let pendingDelete: { id: string; title: string } | undefined
  if (action === 'delete') {
    const id = url.searchParams.get('id') ?? ''
    if (url.searchParams.get('confirm') === 'yes') {
      notice = historyStore.delete(id) ? copy.deleted : copy.notFound
    } else {
      // One press asks, the second one removes: a visit is the only record that this page was ever
      // read, and the row is a single link away from a mis-click.
      const target = historyStore.list({ limit: 1_000 }).find((visit) => visit.id === id)
      if (target === undefined) notice = copy.notFound
      else pendingDelete = { id: target.id, title: target.title || target.url }
    }
  } else if (action === 'clear' && url.searchParams.get('confirm') === 'yes') {
    historyStore.clear()
    notice = copy.cleared
  } else if (action === 'remove-cleaned') {
    const id = url.searchParams.get('id') ?? ''
    cleanedNotice = deps.cleaned?.remove(id) ? copy.cleanedRemoved : copy.notFound
  } else if (action === 'clear-cleaned' && url.searchParams.get('confirm') === 'yes') {
    deps.cleaned?.clear()
    cleanedNotice = copy.cleanedCleared
  }

  const cleaned = deps.cleaned?.list() ?? []
  const display = deps.historyListRows({ query, limit: 500 }, profileId)
  const visits = display.rows
  const total = display.total
  if (notice === '' && display.problems.length > 0) notice = display.problems[0] ?? ''
  const showClearConfirm = action === 'clear'
  const groups = new Map<string, typeof visits>()
  const dayFormat = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
  for (const visit of visits) {
    const key = dayFormat.format(new Date(visit.visitedAt))
    const group = groups.get(key) ?? []
    group.push(visit)
    groups.set(key, group)
  }

  const preservedQuery = query ? `&q=${encodeURIComponent(query)}` : ''
  const groupHtml = [...groups.entries()].map(([label, groupVisits]) => `
    <section>
      <h2>${deps.escapeHtml(label)}</h2>
      <div class="items">
        ${groupVisits.map((visit) => {
          const icon = deps.favicons()?.urlFor(visit.url) ?? null
          return `
          <article>
            <a class="visit" href="${deps.escapeHtml(visit.url)}">
              ${icon === null
                ? '<span class="favicon empty" aria-hidden="true"></span>'
                : `<img class="favicon" alt="" src="${deps.escapeHtml(icon)}">`}
              <strong>${deps.escapeHtml(visit.title || visit.url)}</strong>
              <span>${deps.escapeHtml(visit.url)}</span>
            </a>
            <div class="visit-side">
              <time>${deps.escapeHtml(timeFormat.format(new Date(visit.visitedAt)))}</time>
              ${visit.id === null
                ? `<span class="count">${deps.escapeHtml(copy.imported)}</span>`
                : `<a class="remove" href="aster://history?action=delete&id=${encodeURIComponent(visit.id)}${preservedQuery}">${deps.escapeHtml(copy.remove)}</a>`}
            </div>
          </article>
        `}).join('')}
      </div>
    </section>
  `).join('')

  const summary = historySummary(copy, notice, total, visits.length, deps.escapeHtml)
  const showCleanedClearConfirm = action === 'clear-cleaned'
  const cleanedHtml = cleaned.length === 0
    ? `<section class="cleaned"><h2>${deps.escapeHtml(copy.recentlyCleaned)}</h2><p class="notice">${deps.escapeHtml(copy.cleanedEmpty)}</p></section>`
    : `<section class="cleaned">
      <div class="row"><h2>${deps.escapeHtml(copy.recentlyCleaned)}</h2><span class="notice">${deps.escapeHtml(copy.cleanedHint)}</span>
      ${showCleanedClearConfirm
        ? `<a class="danger" href="aster://history?action=clear-cleaned&confirm=yes">${deps.escapeHtml(copy.confirmClearCleaned)}</a>`
        : `<a class="remove" href="aster://history?action=clear-cleaned">${deps.escapeHtml(copy.clearCleaned)}</a>`}</div>
      <div class="items">
        ${cleaned.map((tab) => `
          <article>
            <a class="visit" href="aster://history?action=restore&id=${encodeURIComponent(tab.id)}">
              <span class="favicon empty" aria-hidden="true"></span>
              <strong>${deps.escapeHtml(tab.title || tab.url)}</strong>
              <span>${deps.escapeHtml(tab.url)}</span>
            </a>
            <div class="visit-side">
              <time>${deps.escapeHtml(timeFormat.format(new Date(tab.cleanedAt)))}</time>
              <a class="remove" href="aster://history?action=remove-cleaned&id=${encodeURIComponent(tab.id)}">${deps.escapeHtml(copy.removeCleaned)}</a>
            </div>
          </article>
        `).join('')}
      </div>
    </section>`

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${deps.escapeHtml(copy.title)}</title>
<style>
${pageTokens(deps.pageFontScale())}
  * { box-sizing: border-box; }
  body {
    min-height: 100vh; margin: 0; color: var(--ink); background: var(--backboard);
    font-family: "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  }
  header, main { width: min(900px, calc(100% - 52px)); margin: auto; }
  header { padding: 32px 0 16px; }
  h1 { margin: 0 0 18px; font-size: calc(32px * var(--font-scale)); line-height: 1.15; letter-spacing: -.02em; font-weight: 600; }
  .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  form.search { flex: 1; min-width: 220px; display: flex; height: 36px; overflow: hidden; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
  form.search input { flex: 1; min-width: 0; border: 0; padding: 0 12px; outline: 0; color: inherit; background: transparent; font: inherit; font-size: calc(13px * var(--font-scale)); }
  form.search button { border: 0; padding: 0 14px; background: var(--accent); color: var(--accent-ink); font-size: calc(13px * var(--font-scale)); font-weight: 600; cursor: pointer; }
  .danger, .quiet { height: 36px; padding: 0 12px; display: inline-flex; align-items: center; border-radius: var(--radius-md); font-size: calc(12px * var(--font-scale)); text-decoration: none;
                    transition: color var(--motion-hover) var(--motion-ease), border-color var(--motion-hover) var(--motion-ease); }
  .danger { border: 1px solid var(--danger); color: var(--danger-text); background: var(--danger-surface); }
  .danger:hover { border-color: var(--danger-text); }
  .quiet { border: 1px solid var(--border); color: var(--ink-muted); background: var(--surface); }
  .quiet:hover { color: var(--ink); }
  .notice { margin: 10px 0 0; color: var(--ink-muted); font-size: calc(12px * var(--font-scale)); }
  .confirm { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; width: min(900px, calc(100% - 52px));
             margin: 12px auto 0; padding: 10px 12px; border: 1px solid var(--danger); border-radius: 8px;
             background: var(--danger-surface); color: var(--danger-text); font-size: calc(13px * var(--font-scale)); }
  .confirm a { padding: 2px 8px; border-radius: var(--radius-md); text-decoration: none; font-size: calc(12px * var(--font-scale)); }
  .confirm a:hover { background: var(--surface-secondary); }
  main { padding-bottom: 34px; }
  section { margin-top: 18px; }
  h2 { margin: 0 0 8px; font-size: calc(13px * var(--font-scale)); color: var(--ink-muted); font-weight: 600; }
  .items { display: flex; flex-direction: column; gap: 8px; }
  article {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px;
    padding: 12px 16px; border-radius: var(--radius-md); background: var(--surface);
  }
  .visit { min-width: 0; display: grid; grid-template-columns: 16px minmax(0, 1fr); column-gap: 8px; align-items: center; color: inherit; text-decoration: none; }
  .visit .favicon { grid-column: 1; grid-row: 1 / span 2; width: 16px; height: 16px; margin: 0; padding: 0; border-radius: var(--radius-sm); }
  .visit .favicon.empty { background: var(--surface-secondary); }
  .visit strong { grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(13px * var(--font-scale)); font-weight: 600;
                  transition: color var(--motion-hover) var(--motion-ease); }
  .visit span { grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .visit:hover strong { color: var(--accent); }
  .visit-side { display: flex; align-items: center; gap: 8px; }
  time { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .remove { color: var(--ink-muted); font-size: calc(12px * var(--font-scale)); text-decoration: none; padding: 4px 8px; border-radius: var(--radius-md);
            transition: color var(--motion-hover) var(--motion-ease), background-color var(--motion-hover) var(--motion-ease); }
  .remove:hover { color: var(--danger-text); background: var(--danger-surface); }
  .empty { margin-top: 32px; padding: 32px; text-align: center; border-radius: var(--radius-lg); color: var(--ink-faint); font-size: calc(16px * var(--font-scale)); }
  .count { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  @media (max-width: 620px) { article { grid-template-columns: 1fr; } .visit-side { justify-content: space-between; } }
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: var(--motion-off) !important;
      animation-iteration-count: 1 !important;
      transition-duration: var(--motion-off) !important;
    }
  }
</style>
</head>
<body>
<header>
  <h1>${deps.escapeHtml(copy.title)}</h1>
  <div class="row">
    <form action="aster://history" class="search" method="GET">
      <input autocomplete="off" name="q" placeholder="${deps.escapeHtml(copy.searchPlaceholder)}" value="${deps.escapeHtml(query)}">
      <button type="submit">${deps.escapeHtml(copy.search)}</button>
    </form>
    ${showClearConfirm
      ? `<a class="danger" href="aster://history?action=clear&confirm=yes${preservedQuery}">${deps.escapeHtml(copy.confirmClear)}</a>`
      : `<a class="danger" href="aster://history?action=clear${preservedQuery}">${deps.escapeHtml(copy.clear)}</a>`}
    <a class="quiet" href="aster://newtab">${deps.escapeHtml(copy.newTab)}</a>
  </div>
  <p class="notice">${summary}</p>
</header>
${pendingDelete === undefined ? '' : `<div class="confirm" role="alert">
  <span>${deps.escapeHtml(fill(copy.removeQuestion, { title: pendingDelete.title }))}</span>
  <a class="danger" href="aster://history?action=delete&id=${encodeURIComponent(pendingDelete.id)}&confirm=yes${preservedQuery}">${deps.escapeHtml(copy.confirmRemove)}</a>
  <a class="quiet" href="aster://history?q=${encodeURIComponent(query)}">${deps.escapeHtml(copy.cancel)}</a>
</div>`}
<main>
  ${cleanedNotice === '' ? '' : `<p class="notice" role="status">${deps.escapeHtml(cleanedNotice)}</p>`}
  ${cleanedHtml}
  ${visits.length === 0
    ? `<div class="empty">${deps.escapeHtml(copy.empty)}</div>`
    : groupHtml}
</main>
</body>
</html>`
}

export function historyPageRoute(url: URL, deps: AsterPageDeps): Response {
  if (url.searchParams.get('action') === 'restore') {
    const tab = cleanedStore()?.take(url.searchParams.get('id') ?? '') ?? null
    if (tab !== null) {
      return new Response(null, {
        status: 302,
        headers: { location: tab.url, 'cache-control': 'no-store' }
      })
    }
  }
  const html = historyPage(url, {
    pageLanguage: deps.pageLanguage,
    pageFontScale: deps.pageFontScale,
    activeProfileId: deps.activeProfileId,
    storesFor: deps.storesFor,
    historyListRows: deps.historyListRows,
    favicons: deps.favicons,
    escapeHtml: deps.escapeHtml,
    cleaned: cleanedStore()
  })
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  })
}

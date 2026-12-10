/**
 * The "what you've seen" results page, generated in main and shown as its own tab.
 *
 * A page rather than a dropdown: the model may take a few seconds, and a palette that freezes while it
 * does is exactly the failure this feature was fixed for. The palette closes as soon as the row is
 * chosen; this tab opens at once and says what happened. A new tab that is later opened is an ordinary
 * new tab - nothing about this feature is installed into the address bar or the new-tab page.
 *
 * The list is user-controlled text from history, so every title and address is escaped before it
 * reaches the html, and the address is only rendered as a link when it is one of the schemes the
 * browser navigates to.
 */
import type { RankedVisit } from './history-rank'
import { fill, pageCopy, type PageLanguage } from '../shared/page-copy'

export type Escape = (value: string) => string

export interface RecallPageOptions {
  readonly query: string
  readonly visits: readonly RankedVisit[]
  /** True when the model's words were used; the page says so rather than pretending it was instant. */
  readonly widened: boolean
  readonly escape: Escape
  readonly style: string
  readonly lang?: PageLanguage
}

const linkable = (url: string): boolean => /^(https?|aster):\/\//i.test(url)

const row = (visit: RankedVisit, escape: Escape): string => {
  const title = visit.title.trim() === '' ? visit.url : visit.title
  const address = visit.url.replace(/^https?:\/\//i, '')
  const label = `<span class="title">${escape(title)}</span><span class="url">${escape(address)}</span>`
  return linkable(visit.url)
    ? `<li><a class="hit" href="${escape(visit.url)}">${label}</a></li>`
    : `<li><span class="hit">${label}</span></li>`
}

export const renderRecallPage = ({ query, visits, widened, escape, style, lang = 'zh-CN' }: RecallPageOptions): string => {
  const { htmlLang, recall: copy } = pageCopy(lang)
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
      <p class="summary">${escape(fill(copy.summary, { shown: visits.length, query }))}</p>
      <p class="note">${escape(widened ? copy.model : copy.local)}</p>
    </header>
    ${
      visits.length === 0
        ? `<p class="empty">${escape(copy.empty)}</p>`
        : `<ul class="hits">${visits.map((visit) => row(visit, escape)).join('')}</ul>`
    }
    <footer>
      <a href="aster://newtab">${escape(copy.newTab)}</a>
      <a href="aster://history">${escape(copy.openHistory)}</a>
    </footer>
  </main>
</body>
</html>`
}

/** Page rules using only variables the shared page tokens define. */
export const RECALL_CSS = `
  .summary { margin: 0; color: var(--ink); font-size: calc(14px * var(--font-scale)); overflow-wrap: anywhere; }
  .note { margin: 6px 0 22px; color: var(--ink-muted); font-size: calc(12px * var(--font-scale)); }
  .hits { display: flex; flex-direction: column; gap: 4px; padding: 0; margin: 0; list-style: none; }
  .hit {
    display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border-radius: 8px;
    text-decoration: none; color: var(--ink);
  }
  .hit:hover { background: var(--hover); }
  .title { font-size: calc(14px * var(--font-scale)); font-weight: 600; overflow-wrap: anywhere; }
  .url { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); overflow-wrap: anywhere; }
  .empty { margin-top: 28px; padding: 24px; text-align: center; border: 1px dashed var(--border); border-radius: 12px; color: var(--ink-faint); font-size: calc(16px * var(--font-scale)); }
  footer { margin-top: 28px; display: flex; gap: 18px; }
  footer a { color: var(--accent); font-size: calc(13px * var(--font-scale)); text-decoration: none; }
  footer a:hover { text-decoration: underline; }
`

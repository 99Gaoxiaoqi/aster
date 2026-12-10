/**
 * The page a translation lands on.
 *
 * A page rather than a panel, for the reason every other surface in this app is a page: an overlay
 * drawn over the page's rectangle sits under the native view and cannot be seen.
 *
 * Three states, and each says what happened in its own words rather than showing an empty box:
 *
 *   pending  the request is in flight (the page is served after it completes, so this is only used
 *            when the request could not even start)
 *   done     the translation, plus the original underneath for comparison
 *   error    what went wrong, including "select some text first" and "that is too long"
 *
 * Two things were added after the first version, both for failures that looked like success:
 *
 *   `note`   a sentence about *how* the result was produced - the text was already in the target
 *            language, or the configured model failed and the conversation model answered instead.
 *            A translation that silently came from somewhere else is a result the reader cannot
 *            judge.
 *   `retry`  a link back to the same request. A failed page with no way forward makes the person
 *            select or navigate again, which is the point at which they give up.
 *
 * The words come from `pageCopy`, the same table the other generated pages use: this page is served
 * by main, outside the renderer's catalogs, and an English window that gets a Chinese error here is
 * exactly the half-translated app the table exists to avoid.
 */
import { pageCopy, type PageLanguage } from '../shared/page-copy'

export type TranslateState = 'pending' | 'done' | 'error'

export type Escape = (value: string) => string

export interface TranslatePageOptions {
  state: TranslateState
  /** The translated text, when there is one. */
  translated?: string
  /** The text that was sent, so the reader can check the translation against it. */
  original?: string
  /** What went wrong, already plain text. */
  reason?: string
  /** How the result was produced, when that differs from the obvious answer. */
  note?: string
  /** Where "try again" goes; absent when retrying cannot help (an empty selection). */
  retryHref?: string
  escape: Escape
  style: string
  lang?: PageLanguage
}

export const renderTranslatePage = ({
  state,
  translated,
  original,
  reason,
  note,
  retryHref,
  escape,
  style,
  lang = 'zh-CN'
}: TranslatePageOptions): string => {
  const copy = pageCopy(lang).translate
  const noteHtml = note === undefined ? '' : `<p class="note">${escape(note)}</p>`
  const retryHtml =
    retryHref === undefined ? '' : `<a class="retry" href="${escape(retryHref)}">${escape(copy.retry)}</a>`

  const body = ((): string => {
    if (state === 'done' && translated !== undefined) {
      return `
    ${noteHtml}
    <section class="result">
      <h2>${escape(copy.result)}</h2>
      <p class="translated">${escape(translated).replace(/\n/g, '<br>')}</p>
    </section>
    ${
      original === undefined
        ? ''
        : `<section class="source">
      <h2>${escape(copy.source)}</h2>
      <p class="original">${escape(original).replace(/\n/g, '<br>')}</p>
    </section>`
    }
    ${retryHtml}`
    }
    if (state === 'pending') {
      return `<p class="empty">${escape(copy.pending)}</p>${retryHtml}`
    }
    return `<p class="empty">${escape(reason ?? copy.empty)}</p>${retryHtml}`
  })()

  return `<!doctype html>
<html lang="${escape(pageCopy(lang).htmlLang)}">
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
      <p class="summary">${escape(copy.summary)}</p>
      <p class="hint">${escape(copy.hint)}</p>
    </header>
    ${body}
  </main>
</body>
</html>`
}

/** Page rules, using only variables the caller defined. */
export const TRANSLATE_CSS = `
  .summary { margin: 0 0 18px; color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); }
  .hint { margin: 0 0 18px; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .note { margin: 0 0 14px; padding: 10px 12px; border-left: 3px solid var(--accent); background: var(--accent-wash); border-radius: var(--radius-sm); color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); }
  section { margin-top: 18px; }
  h2 { margin: 0 0 8px; font-size: calc(13px * var(--font-scale)); color: var(--ink-muted); font-weight: 600; }
  .translated, .original {
    margin: 0; padding: 14px 16px; border: 1px solid var(--separator); border-radius: var(--radius-md);
    background: var(--surface); font-size: calc(15px * var(--font-scale)); line-height: 1.7;
  }
  .source .original { color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); }
  .empty { margin-top: 30px; padding: 24px; text-align: center; border: 1px dashed var(--border); border-radius: var(--radius-md); color: var(--ink-faint); font-size: calc(16px * var(--font-scale)); }
  .retry {
    display: inline-block; margin-top: 14px; padding: 8px 16px; border-radius: var(--radius-md); border: 1px solid var(--border);
    background: var(--control-rest); color: var(--ink); font-size: calc(13px * var(--font-scale)); text-decoration: none;
  }
  .retry:hover { background: var(--control-hover); border-color: var(--border-strong); }
`

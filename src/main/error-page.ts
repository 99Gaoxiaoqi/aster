/**
 * The page a failed navigation lands on.
 *
 * `did-fail-load` gives a code and an English description; neither is what a person needs. The code is
 * stable and documented (Chromium's `net_error_list`), so it is the input to a small classification,
 * and the classification is the input to a sentence. That split is the whole module: `classifyLoadError`
 * is testable arithmetic on numbers, and `renderErrorPage` is a string with an escalated url in it.
 *
 * Two rules that shaped the text:
 *
 *   The address is echoed, because the common failure is a typo in the address bar and the user cannot
 *   fix what they cannot see. It goes into the page escaped and into the retry link raw - two readers,
 *   two encodings, the same split the bookmarks page documents.
 *
 *   A certificate warning normally stops. If the user explicitly clicks "continue anyway", the link is a
 *   one-time main-process token; only that click records a per-session bypass, and the page itself
 *   still carries no script.
 *
 * No script: the page renders user-influenced text (the url), and a page with no script has nothing to
 * inject into.
 */
import { fill, pageCopy, type PageErrorKind, type PageLanguage } from '../shared/page-copy'

export type ErrorKind = 'dns' | 'offline' | 'refused' | 'timeout' | 'certificate' | 'blocked' | 'other'

export type Escape = (value: string) => string

/**
 * Chromium net error codes, grouped.
 *
 * The boundaries matter more than the individual numbers: certificate errors occupy -200..-299 and the
 * TLS handshake failures sit beside them, so a code this build has never seen in that range still gets
 * the certificate warning rather than a generic sentence. Everything unrecognised falls to `other`,
 * which is an honest answer.
 */
export const classifyLoadError = (code: number): ErrorKind => {
  if (code === -105 || code === -137 || code === -119 || code === -400) return 'dns'
  if (code === -106 || code === -21 || code === -15) return 'offline'
  if (code === -102 || code === -100 || code === -101 || code === -103 || code === -104 || code === -109) {
    return 'refused'
  }
  if (code === -7 || code === -118) return 'timeout'
  if ((code <= -200 && code >= -299) || code === -107 || code === -113 || code === -117 || code === -379 || code === -501) {
    return 'certificate'
  }
  if (code === -20 || code === -27 || code === -30 || code === -312 || code === -302) return 'blocked'
  return 'other'
}

interface ErrorCopy {
  title: string
  /** `{host}` is replaced after escaping, so a hostname can never introduce markup. */
  body: string
}

export const errorCopy = (kind: ErrorKind, lang: PageLanguage = 'zh-CN'): ErrorCopy => {
  const copy = pageCopy(lang).error
  return { title: copy.title[kind as PageErrorKind], body: copy.body[kind as PageErrorKind] }
}

/** The hostname for the copy, or the whole url when it has no parseable host (a malformed address). */
const hostOf = (url: string): string => {
  try {
    const parsed = new URL(url)
    return parsed.hostname === '' ? url : parsed.hostname
  } catch {
    return url
  }
}

/**
 * The word above the title. It used to be the classification itself ("dns", "offline"), which is an
 * internal name: it tells the reader nothing they can act on, and it looks like a debugging build.
 */
export const errorKindLabel = (kind: ErrorKind, lang: PageLanguage = 'zh-CN'): string =>
  pageCopy(lang).error.kind[kind as PageErrorKind]

export interface ErrorPageOptions {
  /** The address that failed, as the user typed it or as the tab resolved it. */
  url: string
  code: number
  /** Chromium's own description, shown in the folded details: useful when searching, harmless when ignored. */
  description: string
  escape: Escape
  /** The shared `:root` block, injected like every other generated page. */
  style: string
  /** The language the app is set to; generated pages must not speak a different one. */
  lang?: PageLanguage
  /** One-time continuation link, only supplied for a confirmed certificate failure. */
  continueHref?: string | null
}

export const renderErrorPage = ({ url, code, description, escape, style, lang = 'zh-CN', continueHref = null }: ErrorPageOptions): string => {
  const kind = classifyLoadError(code)
  const copy = pageCopy(lang).error
  const body = fill(copy.body[kind as PageErrorKind], { host: escape(hostOf(url)) })
  // Only an http(s) address is retryable. A retry link to a malformed or internal address is a button
  // that fails the same way twice.
  const retryable = /^https?:\/\//i.test(url)

  return `<!doctype html>
<html lang="${pageCopy(lang).htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(copy.title[kind as PageErrorKind])}</title>
<style>${style}</style>
</head>
<body>
  <main>
    <h1>${escape(copy.title[kind as PageErrorKind])}</h1>
    <p class="reason">${body}</p>
    <p class="target"><span>${escape(copy.address)}</span><code>${escape(url)}</code></p>
    <p class="actions">
      ${retryable ? `<a class="retry" href="${escape(url)}">${escape(copy.retry)}</a>` : ''}
      ${continueHref === null ? '' : `<a class="continue" href="${escape(continueHref)}">${escape(copy.continueAnyway)}</a>`}
      <a class="home" href="aster://newtab">${escape(copy.newTab)}</a>
    </p>
    <details class="code">
      <summary>${escape(copy.code)} ${escape(String(code))} · ${escape(errorKindLabel(kind, lang))}</summary>
      ${description === '' ? '' : `<p>${escape(description)}</p>`}
    </details>
  </main>
</body>
</html>`
}

/**
 * Page rules, variables only.
 *
 * A hex literal here would be another copy of the palette outside the two blocks `inline-theme-parity`
 * reads. The test below keeps it that way.
 */
export const ERROR_CSS = `
  body { min-height: 100vh; display: grid; align-content: center; padding: 24px; }
  main { width: min(560px, 100%); margin: 0 auto; }
  h1 { margin: 0 0 12px; font-size: calc(22px * var(--font-scale)); line-height: 1.25; font-weight: 700; letter-spacing: -.02em; }
  .reason { margin: 0 0 24px; color: var(--ink-muted); font-size: calc(14px * var(--font-scale)); line-height: 1.6; }
  .target { display: flex; align-items: baseline; gap: 8px; margin: 0 0 24px; padding: 8px 12px;
            border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
  .target span { flex: 0 0 auto; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .target code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
                 color: var(--ink); font-size: calc(13px * var(--font-scale)); }
  .actions { display: flex; align-items: center; gap: 8px; margin: 0 0 24px; }
  .actions a { display: inline-flex; align-items: center; height: 36px; padding: 0 16px; border-radius: var(--radius-md);
               border: 1px solid var(--border); color: var(--ink); font-size: calc(13px * var(--font-scale)); text-decoration: none; }
  .actions a:hover { border-color: var(--accent); color: var(--accent); }
  .actions a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .actions .retry { border-color: var(--danger); color: var(--danger-text); background: var(--danger-surface); }
  .code { margin: 0; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .code summary { cursor: pointer; }
  .code summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .code p { margin: 8px 0 0; }
`

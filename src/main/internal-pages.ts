/**
 * The two internal-page helpers: reload a generated page, and draw the unknown-address page.
 *
 * Moved out of `src/main/index.ts` (#151 cut 4, G4). The functions are the originals; the composition
 * root passes one context object instead of a wall of thunks, so the root keeps one line and this file
 * keeps the three values it reads.
 */

import type { PageLanguage } from '../shared/page-copy'
import { pageCopy } from '../shared/page-copy'
import { pageTokens } from './protocol/page-tokens'
import { escapeHtml } from './shared/html'
import type { WindowContext } from './window/create'
import type { WindowRegistry } from './window-registry'

export interface InternalPagesContext {
  windows: Pick<WindowRegistry<WindowContext>, 'regular'>
  pageLanguage: () => PageLanguage
  pageFontScale: () => number
}

export interface InternalPages {
  reloadInternalPage: (prefix: string) => void
  unknownInternalPage: (url: URL) => string
}

export function createInternalPages(ctx: InternalPagesContext): InternalPages {
  const { windows, pageLanguage, pageFontScale } = ctx

  /**
   * Reload an open generated page after an undo changed what it shows.
   *
   * The page is a static document, so a restored row would otherwise appear only on the next visit.
   * Only the named page is reloaded: reloading the tab in front because an undo happened in the sidebar
   * would throw away a half-filled form on the page the person is actually using.
   */
  function reloadInternalPage(prefix: string): void {
    for (const entry of windows.regular()) {
      const manager = entry.value.browser
      for (const tab of manager.listTabs()) {
        if (tab.url.startsWith(prefix)) manager.reload(tab.id)
      }
    }
  }

  /**
   * The catch-all for an `aster://` address nothing recognised.
   *
   * It used to draw the new-tab marketing page, which made a typo look like a working address: the page
   * said "Ask, browse, act" and offered a search box while the address bar showed `aster://typo`. An
   * unknown internal address says so, and offers the two places a person is likely to have meant.
   */
  function unknownInternalPage(url: URL): string {
    const lang = pageLanguage()
    const { htmlLang, unknown: copy } = pageCopy(lang)
    return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(copy.title)}</title>
<style>
${pageTokens(pageFontScale())}
  * { box-sizing: border-box; }
  body {
    min-height: 100vh; margin: 0; display: grid; place-items: center;
    font-family: "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
    color: var(--ink); background: var(--backboard);
  }
  main { width: min(680px, calc(100vw - 64px)); text-align: center; }
  mark { font-size: calc(12px * var(--font-scale)); font-weight: 700; letter-spacing: .18em; text-transform: uppercase; color: var(--ink-faint); }
  h1 { margin: 14px 0 20px; font-size: calc(22px * var(--font-scale)); line-height: 1.2; letter-spacing: -.02em; font-weight: 700; }
  .target { margin: 0 0 22px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px;
            background: var(--surface); color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); overflow-wrap: anywhere; }
  .actions { display: flex; justify-content: center; gap: 10px; margin: 0; }
  .actions a { display: inline-flex; align-items: center; height: 34px; padding: 0 14px; border: 1px solid var(--border);
               border-radius: var(--radius-md); color: var(--ink); background: var(--surface); font-size: calc(13px * var(--font-scale)); text-decoration: none; }
  .actions a:hover { border-color: var(--accent); color: var(--accent); }
</style>
</head>
<body>
<main>
  <mark>Aster</mark>
  <h1>${escapeHtml(copy.heading)}</h1>
  <p class="target"><code>${escapeHtml(url.href)}</code></p>
  <p class="actions">
    <a href="aster://newtab">${escapeHtml(copy.newTab)}</a>
    <a href="aster://history">${escapeHtml(copy.history)}</a>
  </p>
</main>
</body>
</html>`
  }

  return { reloadInternalPage, unknownInternalPage }
}

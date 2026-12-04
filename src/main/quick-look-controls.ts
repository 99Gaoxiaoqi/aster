/**
 * The Quick Look card's two controls, as a page.
 *
 * The card is a native view over a page, so its controls cannot be renderer DOM - the shell is painted
 * underneath every page view. They cannot be page DOM either: injecting a toolbar into an arbitrary
 * site would be one more thing a site can restyle, hide or break, and it would vanish on navigation.
 *
 * So they are a second, tiny view of their own, and its page is generated here. It has no bridge: the
 * buttons are plain links to `aster://quick-look`, which main answers by performing the action. That is
 * the same shape the history page's delete links use - a link a page can follow, handled where the
 * state lives.
 *
 * The background is transparent, as the link pill's is: the buttons read as floating over the page's
 * dimmed edge, not as a second panel.
 */
import type { PageLanguage } from '../shared/page-copy'

const COPY = {
  'zh-CN': { close: '关闭速览', closeHint: '关闭速览（Esc）', open: '在新标签页中打开', openHint: '在新标签页中打开（Ctrl+O）' },
  en: { close: 'Close quick look', closeHint: 'Close quick look (Esc)', open: 'Open in a new tab', openHint: 'Open in a new tab (Ctrl+O)' }
} as const

export const renderQuickLookControls = (lang: PageLanguage): string => {
  const copy = COPY[lang]
  return `<!doctype html>
<html lang="${lang === 'en' ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8">
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; }
  body {
    display: grid;
    align-content: start;
    gap: 6px;
    font: 13px/1 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif;
  }
  a {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    box-sizing: border-box;
    border-radius: 50%;
    border: 1px solid color-mix(in srgb, CanvasText 14%, transparent);
    background: Canvas;
    color: CanvasText;
    text-decoration: none;
    box-shadow: 0 2px 10px color-mix(in srgb, CanvasText 22%, transparent);
  }
  a:hover { background: color-mix(in srgb, CanvasText 10%, Canvas); }
  a:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
</style>
</head>
<body>
  <a href="aster://quick-look/close" aria-label="${copy.close}" title="${copy.closeHint}">&#x2715;</a>
  <a href="aster://quick-look/promote" aria-label="${copy.open}" title="${copy.openHint}">&#x2197;</a>
</body>
</html>`
}

/**
 * The selection card's document.
 *
 * A generated page, like the error and translate pages: it is served by main so it needs no network and
 * no bridge, and the controls are plain links answered by the same `aster://` handler. That is also why
 * the apply links carry only the card id and a mode - the rewritten text stays in main, where the agent
 * returned it, instead of travelling through a URL a page could read.
 *
 * The colours are the platform's system colours rather than this app's tokens: the card is its own
 * document and has no stylesheet to inherit, and system colours are the one palette that follows the
 * operating system's light/dark choice without a second copy of every value.
 */
import { selectionCopy, type SelectionLanguage } from '../shared/selection-copy'
import { SELECTION_CARD_URL, type SelectionCardData } from '../shared/selection-card'

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const CARD_CSS = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    font: 13px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
    background: Canvas;
    color: CanvasText;
    display: flex;
    flex-direction: column;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px 6px;
    font-weight: 700;
  }
  header a {
    color: GrayText;
    text-decoration: none;
    font-size: 18px;
    line-height: 1;
    padding: 2px 6px;
    border-radius: 6px;
  }
  header a:hover { background: color-mix(in srgb, CanvasText 10%, transparent); color: CanvasText; }
  main { padding: 0 12px 12px; overflow: auto; flex: 1; }
  .answer { white-space: pre-wrap; overflow-wrap: anywhere; margin: 2px 0 10px; }
  .status, .hint { color: GrayText; }
  .notice { margin: 8px 0 0; padding: 7px 9px; border-left: 3px solid GrayText; }
  .error { color: CanvasText; padding: 7px 9px; border: 1px solid GrayText; border-radius: 6px; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .button {
    display: inline-block;
    padding: 5px 10px;
    border: 1px solid GrayText;
    border-radius: 6px;
    color: CanvasText;
    text-decoration: none;
    font: inherit;
  }
  .button:hover { background: color-mix(in srgb, CanvasText 8%, transparent); }
  details { margin-top: 8px; color: GrayText; }
  details pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; margin: 4px 0 0; }
`

const link = (action: string, id: string, extra = ''): string =>
  `${SELECTION_CARD_URL}/${action}?id=${encodeURIComponent(id)}${extra}`

export const renderSelectionCardPage = (input: { data: SelectionCardData; lang: SelectionLanguage }): string => {
  const { data } = input
  const copy = selectionCopy(input.lang)
  const title =
    data.kind === 'explain' ? copy.explainTitle : data.kind === 'ask' ? copy.askTitle : copy.rewriteTitle
  const htmlLang = input.lang === 'en' ? 'en' : 'zh-CN'
  const answer =
    data.status === 'loading'
      ? `<p class="status">${escapeHtml(copy.loading)}</p>`
      : data.status === 'error'
        ? `<p class="error">${escapeHtml(data.error ?? copy.failed)}</p>`
        : `<div class="answer">${escapeHtml(data.answer ?? '')}</div>`

  const rewriteActions =
    data.kind === 'rewrite' && data.status === 'done' && data.answer !== undefined && data.answer.trim() !== ''
      ? data.editable
        ? `<div class="actions">
            <a class="button" href="${link('apply', data.id, '&mode=replace')}">${escapeHtml(copy.replace)}</a>
            <a class="button" href="${link('apply', data.id, '&mode=insert')}">${escapeHtml(copy.insert)}</a>
            <a class="button" href="${link('apply', data.id, '&mode=after')}">${escapeHtml(copy.after)}</a>
            <a class="button" href="${link('copy', data.id)}">${escapeHtml(copy.copyResult)}</a>
          </div>`
        : `<p class="hint">${escapeHtml(copy.notEditable)}</p>
          <div class="actions"><a class="button" href="${link('copy', data.id)}">${escapeHtml(copy.copyResult)}</a></div>`
      : data.kind === 'rewrite' && data.status === 'done'
        ? `<p class="hint">${escapeHtml(copy.alreadySame)}</p>
          <div class="actions"><a class="button" href="${link('copy', data.id)}">${escapeHtml(copy.copyResult)}</a></div>`
        : ''

  const original =
    data.kind === 'rewrite' && data.status === 'done'
      ? `<details><summary>${escapeHtml(copy.original)}</summary><pre>${escapeHtml(data.text)}</pre></details>`
      : ''

  const notice = data.notice === undefined ? '' : `<p class="notice">${escapeHtml(data.notice)}</p>`

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${CARD_CSS}</style>
</head>
<body>
<header>
  <span>${escapeHtml(title)}</span>
  <a aria-label="${escapeHtml(copy.close)}" href="${link('close', data.id)}" title="${escapeHtml(copy.close)}">×</a>
</header>
<main>
${answer}
${rewriteActions}
${original}
${notice}
</main>
</body>
</html>`
}

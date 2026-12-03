/**
 * The page a translated selection lands on.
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
 */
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
  escape: Escape
  style: string
}

export const renderTranslatePage = ({ state, translated, original, reason, escape, style }: TranslatePageOptions): string => {
  const body = ((): string => {
    if (state === 'done' && translated !== undefined) {
      return `
    <section class="result">
      <h2>译文</h2>
      <p class="translated">${escape(translated).replace(/\n/g, '<br>')}</p>
    </section>
    ${
      original === undefined
        ? ''
        : `<section class="source">
      <h2>原文</h2>
      <p class="original">${escape(original).replace(/\n/g, '<br>')}</p>
    </section>`
    }`
    }
    if (state === 'pending') {
      return '<p class="empty">正在翻译…</p>'
    }
    return `<p class="empty">${escape(reason ?? '没有可翻译的内容')}</p>`
  })()

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>翻译</title>
<style>${style}</style>
</head>
<body>
  <main>
    <header>
      <h1>翻译</h1>
      <p class="summary">用当前配置的模型翻译，不额外联网服务</p>
      <p class="hint">模型可在 设置 › Agent › 模型 里单独为翻译指定；默认跟随对话。</p>
    </header>
    ${body}
  </main>
</body>
</html>`
}

/** Page rules, using only variables the caller defined. */
export const TRANSLATE_CSS = `
  .summary { margin: 0 0 18px; color: var(--ink-muted); font-size: 13px; }
  .hint { margin: 0 0 18px; color: var(--ink-faint); font-size: 12px; }
  section { margin-top: 18px; }
  h2 { margin: 0 0 8px; font-size: 13px; color: var(--ink-muted); font-weight: 600; }
  .translated, .original {
    margin: 0; padding: 14px 16px; border: 1px solid var(--separator); border-radius: var(--radius-md);
    background: var(--surface); font-size: 15px; line-height: 1.7;
  }
  .source .original { color: var(--ink-muted); font-size: 13px; }
  .empty { margin-top: 30px; padding: 24px; text-align: center; border: 1px dashed var(--border); border-radius: var(--radius-md); color: var(--ink-faint); }
`

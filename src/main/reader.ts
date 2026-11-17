/**
 * Reading mode: the article, without the page around it.
 *
 * The extraction runs *inside the page*, as a string of JavaScript handed to
 * `webContents.executeJavaScript` in an isolated world. That is not laziness - the alternative is
 * shipping an HTML parser and a Readability clone, and the page already has a parsed DOM in it. The
 * cost is that this file's most important string cannot be unit-tested here, so it is kept boring and
 * its result is validated on the way back in (`readable()`).
 *
 * What the score does, in words: throw away the parts that are never article text, then score every
 * remaining block by how much prose it holds minus how much link text it holds, and take the winner.
 * A menu is mostly links; an article is mostly sentences. That single rule is what makes this work
 * without knowing a single site's markup.
 *
 * Two things it will get wrong, said out loud rather than discovered later: a page that *is* a list of
 * links (an index, a forum) has no article and will return the list; and a page whose text lives in
 * `<canvas>` or a shadow root is invisible to it.
 */

/** The minimum before a result is worth showing; below this it is a page with no article. */
export const MIN_READER_CHARS = 400
export const MAX_READER_CHARS = 60_000

export interface ReaderResult {
  readonly title: string
  readonly byline: string
  readonly text: string
  readonly url: string
}

/**
 * The extractor. Runs in the page, returns `{ title, byline, text }`.
 *
 * Written as one expression so it can be pasted into `executeJavaScript` unchanged, and deliberately
 * without template literals or backticks of its own, which is what makes it legal inside this file's
 * string.
 */
export const EXTRACT_SCRIPT = `(() => {
  const DROP = 'script,style,noscript,iframe,svg,canvas,form,input,button,select,textarea,nav,aside,footer,header,[role=navigation],[role=banner],[role=complementary],[aria-hidden=true]';
  const clone = document.cloneNode(true);
  clone.querySelectorAll(DROP).forEach((node) => node.remove());

  const textOf = (node) => (node.innerText || node.textContent || '').replace(/\\s+/g, ' ').trim();
  const linkTextOf = (node) => {
    let length = 0;
    node.querySelectorAll('a').forEach((a) => { length += textOf(a).length; });
    return length;
  };

  let best = null;
  let bestScore = 0;
  const root = clone.body || clone.documentElement;
  root.querySelectorAll('article, main, section, div, td').forEach((node) => {
    const text = textOf(node);
    if (text.length < 200) return;
    const paragraphs = node.querySelectorAll('p').length;
    const score = text.length + paragraphs * 60 - linkTextOf(node) * 3;
    if (score > bestScore) {
      bestScore = score;
      best = node;
    }
  });

  const container = best || root;
  const blocks = [];
  container.querySelectorAll('h1, h2, h3, p, li, blockquote, pre').forEach((node) => {
    const text = textOf(node);
    if (text.length < 2) return;
    blocks.push({ tag: node.tagName.toLowerCase(), text });
  });

  // A container whose blocks are all tiny is a page of fragments: fall back to its own text so the
  // reader shows the words instead of an empty page.
  let text = blocks.map((block) => (block.tag === 'h1' || block.tag === 'h2' || block.tag === 'h3' ? '## ' + block.text : block.text)).join('\\n\\n');
  if (text.length < 200) text = textOf(container);

  const meta = (name) => {
    const node = document.querySelector('meta[name="' + name + '"], meta[property="' + name + '"]');
    return node ? (node.getAttribute('content') || '').trim() : '';
  };

  return {
    title: (document.querySelector('h1') ? textOf(document.querySelector('h1')) : '') || document.title || '',
    byline: meta('author') || meta('article:author') || '',
    text
  };
})()`

/**
 * Whether what came back is worth rendering.
 *
 * Separate from the extractor because the extractor is not testable here and this is: a page with no
 * article has to produce a sentence, not a blank reader that looks like the feature is broken.
 */
export const readable = (raw: unknown): { ok: true; value: ReaderResult } | { ok: false; reason: string } => {
  if (raw === null || typeof raw !== 'object') return { ok: false, reason: '这页没抽出正文。' }
  const candidate = raw as { title?: unknown; byline?: unknown; text?: unknown }
  const text = typeof candidate.text === 'string' ? candidate.text.trim() : ''
  if (text.length < MIN_READER_CHARS) {
    return {
      ok: false,
      // Both numbers, because "too short" without the threshold is a complaint and not an answer.
      reason: `这页的正文太短（${text.length} 字，至少要 ${MIN_READER_CHARS} 字），可能是一页链接、一个工具界面，或者要登录才能看。`
    }
  }
  return {
    ok: true,
    value: {
      title: typeof candidate.title === 'string' ? candidate.title.trim().slice(0, 300) : '',
      byline: typeof candidate.byline === 'string' ? candidate.byline.trim().slice(0, 200) : '',
      text: text.slice(0, MAX_READER_CHARS),
      url: ''
    }
  }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char)

/** The reader page. Paragraphs, headings, and the original link; nothing else to get in the way. */
export const renderReaderPage = (input: ReaderResult, style: string): string => {
  const blocks = input.text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block !== '')
    .map((block) => {
      const heading = /^(#{1,3})\s+(.*)$/.exec(block)
      if (heading !== null) {
        const level = (heading[1] ?? '#').length + 1
        return `<h${level}>${escapeHtml(heading[2] ?? '')}</h${level}>`
      }
      return `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`
    })
    .join('\n')

  const byline = input.byline === '' ? '' : `<p class="byline">${escapeHtml(input.byline)}</p>`
  const source =
    input.url === ''
      ? ''
      : `<p class="source"><a href="${escapeHtml(input.url)}">原文：${escapeHtml(input.url.slice(0, 120))}</a></p>`

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(input.title === '' ? '阅读模式' : input.title)}</title>
<style>${style}</style>
</head>
<body>
  <main>
    <h1>${escapeHtml(input.title === '' ? '（没有标题）' : input.title)}</h1>
    ${byline}
    <article>${blocks}</article>
    ${source}
  </main>
</body>
</html>`
}

/**
 * What to show when there is no article.
 *
 * Its own renderer rather than an empty article page: a reader with nothing in it is
 * indistinguishable from a reader that failed to load, and the sentence explaining which is the whole
 * point.
 */
export const renderReaderNotice = (reason: string, style: string): string => `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>阅读模式</title><style>${style}</style></head>
<body><main><h1>阅读模式</h1><p class="byline">${escapeHtml(reason)}</p></main></body>
</html>`

/** Reader page rules. Only variables the caller defined, and only the six font steps. */
export const READER_CSS = `
  main { max-width: 46em; margin: 0 auto; }
  h1 { margin: 0 0 8px; font-size: calc(32px * var(--font-scale)); line-height: 1.25; }
  .byline, .source { margin: 0 0 10px; color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); }
  .source a { color: var(--accent); text-decoration: none; }
  article { margin-top: 22px; }
  article p { margin: 0 0 16px; font-size: calc(15px * var(--font-scale)); line-height: 1.75; }
  article h2 { margin: 26px 0 10px; font-size: calc(22px * var(--font-scale)); }
  article h3, article h4 { margin: 20px 0 8px; font-size: calc(15px * var(--font-scale)); }
`

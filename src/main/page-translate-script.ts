/**
 * The code injected into a page frame. Kept as strings because that is what `executeJavaScript`
 * takes; every decision lives in `page-translate-model.ts`, and these functions only walk the DOM,
 * write text nodes back by path, and draw the progress pill.
 *
 * Why not a preload: the page preload is a trust boundary that runs on every site, and in-page
 * translation needs no privileged capability from the page side - it needs main's model key, which is
 * already on the other side. `executeJavaScript` reaches subframes through `WebFrameMain`, so no
 * permission surface is added to every tab for a feature used occasionally.
 */

export interface FrameWriteback {
  /** Absolute path from the document to the block's root element. */
  readonly root: readonly number[]
  readonly texts: ReadonlyArray<{ readonly path: readonly number[]; readonly text: string }>
}

/** The pill's words, chosen by the interface language rather than by the page's. */
export interface PageTranslateLabels {
  readonly working: (done: number, total: number) => string
  readonly done: () => string
  readonly doneFailed: (failed: number, total: number) => string
  readonly already: string
  readonly nothing: string
  readonly noProvider: string
}

export const pageTranslateLabels = (language: 'zh-CN' | 'en'): PageTranslateLabels =>
  language === 'en'
    ? {
        working: (done, total) => `Translating ${done}/${total}`,
        done: () => 'Page translated',
        doneFailed: (failed, total) => `Translated; ${failed}/${total} blocks kept in the original`,
        already: 'This page is already in the target language',
        nothing: 'There is no text to translate on this page',
        noProvider: 'Set a model under Settings › Agent before translating'
      }
    : {
        working: (done, total) => `翻译中 ${done}/${total}`,
        done: () => '本页已翻译',
        doneFailed: (failed, total) => `已翻译；${failed}/${total} 段保留原文`,
        already: '本页已经是目标语言',
        nothing: '本页没有可翻译的文字',
        noProvider: '请先在 设置 › Agent 里配置模型'
      }

const COLLECT_BODY = `
  const OVERLAY = 'aster-translate-overlay'
  const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','PRE','CODE','TEXTAREA','INPUT','SELECT','OPTION','CANVAS','VIDEO','AUDIO','IFRAME','OBJECT','EMBED','HEAD','SVG','MATH'])
  const ATOMS = new Set(['CODE','KBD','SAMP','VAR','MATH','SVG','IMG','MJX-CONTAINER'])
  // The same set the page's own layout treats as inline. Everything else starts a new block.
  const INLINE = new Set(['inline','contents','ruby','ruby-text'])
  const displayOf = (el) => { try { return getComputedStyle(el).display } catch { return 'inline' } }
  const skipAncestors = (el) => {
    for (let a = el; a; a = a.parentElement) {
      if (a.id === OVERLAY) return true
      const tag = (a.tagName || '').toUpperCase()
      if (SKIP.has(tag)) return true
      if (a.isContentEditable) return true
    }
    return false
  }
  const pathOf = (node) => {
    const path = []
    let n = node
    while (n && n.parentNode) {
      path.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n))
      n = n.parentNode
    }
    return path
  }
  const itemsOf = (root) => {
    const items = []
    const walk = (el, path) => {
      const children = el.childNodes
      for (let i = 0; i < children.length; i += 1) {
        const node = children[i]
        const childPath = path.concat(i)
        if (node.nodeType === 3) {
          const value = node.nodeValue || ''
          if (value !== '') items.push({ k: 't', p: childPath, v: value })
          continue
        }
        if (node.nodeType !== 1) continue
        const tag = node.tagName
        if (SKIP.has(tag)) continue
        if (ATOMS.has(tag)) { items.push({ k: 'a', p: childPath, tag }); continue }
        if (!INLINE.has(displayOf(node))) continue
        items.push({ k: 'o', p: childPath, tag })
        walk(node, childPath)
        items.push({ k: 'c', p: childPath, tag })
      }
    }
    walk(root, [])
    return items
  }
  const body = document.body
  if (!body) return { lang: document.documentElement.lang || '', sample: '', blocks: [] }
  const seen = new Set()
  const blocks = []
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  let visited = 0
  while (node && blocks.length < MAX_BLOCKS && visited < 60000) {
    visited += 1
    const parent = node.parentElement
    if (parent && !skipAncestors(parent)) {
      // Climb through inline ancestors until the block that owns this run: the nearest ancestor whose
      // display is not inline, or the body itself.
      let block = parent
      while (block !== body && block.parentElement && INLINE.has(displayOf(block))) block = block.parentElement
      if (block && block.isConnected && !seen.has(block) && block.getClientRects().length > 0) {
        seen.add(block)
        const items = itemsOf(block)
        if (items.length > 0) blocks.push({ root: pathOf(block), items })
      }
    }
    node = walker.nextNode()
  }
  let sample = ''
  for (const block of blocks) {
    for (const item of block.items) {
      if (item.k === 't') sample += item.v
      if (sample.length >= 4000) break
    }
    if (sample.length >= 4000) break
  }
  return { lang: document.documentElement.lang || '', sample, blocks }
`

/** Replaces the max-block placeholder without letting the count come from the page. */
export const collectScript = (maxBlocks = 300): string =>
  `(() => { const MAX_BLOCKS = ${JSON.stringify(Math.max(1, Math.min(1000, Math.round(maxBlocks))))};${COLLECT_BODY} })()`

// The pill lives inside a third-party page, where the app's CSS variables do not exist. Its colours
// are therefore its own; each literal is registered where the gate can see it.
const OVERLAY_BACKGROUND = 'rgba(24, 24, 27, 0.94)' // colour-literal:ok rgba( the pill floats over arbitrary page content, where no app surface token exists
const OVERLAY_INK = '#f4f4f5' // colour-literal:ok #f4f4f5 the same pill's text; needs contrast on the registered background
const OVERLAY_SHADOW = 'rgba(0, 0, 0, 0.28)' // colour-literal:ok rgba( a shadow outside the shadow root has no token to borrow
const OVERLAY_PROGRESS = '#38bdf8' // colour-literal:ok #38bdf8 the progress dot, signalling in-progress
const OVERLAY_DONE = '#22c55e' // colour-literal:ok #22c55e the done dot, signalling success
const OVERLAY_ERROR = '#f97316' // colour-literal:ok #f97316 the degraded dot, signalling blocks left original

const OVERLAY_STYLE = `
  :host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; pointer-events: none; }
  .pill {
    display: inline-flex; align-items: center; gap: 8px; max-width: min(420px, calc(100vw - 32px));
    padding: 8px 12px; border-radius: 10px; box-sizing: border-box;
    background: ${OVERLAY_BACKGROUND}; color: ${OVERLAY_INK};
    font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
    box-shadow: 0 6px 24px ${OVERLAY_SHADOW};
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: ${OVERLAY_PROGRESS}; flex: none; }
  .pill[data-tone="done"] .dot { background: ${OVERLAY_DONE}; }
  .pill[data-tone="error"] .dot { background: ${OVERLAY_ERROR}; }
`

/** Draw or update the progress pill. `autoHideMs` removes it after a final state. */
export const overlayScript = (text: string, tone: 'progress' | 'done' | 'error', autoHideMs = 0): string =>
  `(() => {
    const ID = 'aster-translate-overlay'
    let host = document.getElementById(ID)
    if (!host) {
      host = document.createElement('div')
      host.id = ID
      host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none'
      document.documentElement.appendChild(host)
    }
    const root = host.shadowRoot || host.attachShadow({ mode: 'open' })
    root.innerHTML = ''
    const style = document.createElement('style')
    style.textContent = ${JSON.stringify(OVERLAY_STYLE)}
    const pill = document.createElement('div')
    pill.className = 'pill'
    pill.dataset.tone = ${JSON.stringify(tone)}
    pill.setAttribute('role', 'status')
    const dot = document.createElement('span')
    dot.className = 'dot'
    const label = document.createElement('span')
    label.textContent = ${JSON.stringify(text)}
    pill.appendChild(dot)
    pill.appendChild(label)
    root.appendChild(style)
    root.appendChild(pill)
    if (${JSON.stringify(autoHideMs)} > 0) {
      setTimeout(() => { const el = document.getElementById(ID); if (el) el.remove() }, ${JSON.stringify(autoHideMs)})
    }
  })()`

export const hideOverlayScript = (): string =>
  `(() => { const el = document.getElementById('aster-translate-overlay'); if (el) el.remove() })()`

/**
 * Write translations into the text nodes the collection named.
 *
 * Every replaced node's previous value is kept on the page so "show original" can put it back. The
 * nodes themselves are never replaced: a page's own framework holds references to them, and swapping
 * a paragraph out from under it is how a translated page loses its scripts.
 */
export const applyWritebackScript = (entries: readonly FrameWriteback[]): string =>
  `(() => {
    const store = window.__asterTranslateOriginals || (window.__asterTranslateOriginals = [])
    const resolve = (path, start) => {
      let node = start || document
      for (const index of path) {
        if (!node || !node.childNodes || index >= node.childNodes.length) return null
        node = node.childNodes[index]
      }
      return node
    }
    const entries = ${JSON.stringify(entries)}
    for (const entry of entries) {
      const block = resolve(entry.root, document)
      if (!block) continue
      for (const replacement of entry.texts) {
        const node = resolve(replacement.path, block)
        if (!node || node.nodeType !== 3 || node.nodeValue === replacement.text) continue
        store.push([node, node.nodeValue])
        node.nodeValue = replacement.text
      }
    }
  })()`

/** Put every replaced text node back, newest replacements first so a double pass is safe. */
export const restoreScript = (): string =>
  `(() => {
    const store = window.__asterTranslateOriginals || []
    for (let i = store.length - 1; i >= 0; i -= 1) {
      const node = store[i][0]
      if (node && node.isConnected) node.nodeValue = store[i][1]
    }
    window.__asterTranslateOriginals = []
  })()`

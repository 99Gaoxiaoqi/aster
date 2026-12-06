/// <reference lib="dom" />
/**
 * The page's own translator.
 *
 * One preload in every http(s) frame's isolated world, idle until main tells it to run. It finds the
 * page's paragraphs (runs of inline text between block boundaries, open shadow roots included), sends
 * them to main in small batches, and writes the answers back:
 *
 *   - What a paragraph carries is preserved. Links, emphasis and a span with a class of its own travel
 *     through the request as markers and are copied back around their translated words; code and
 *     images are copied in place. This is the difference between "translated" and "reformatted".
 *   - A block that fails says so where it was. The page keeps translating its other blocks, and the
 *     failed one shows the original plus a retry - a page that silently stops at the first 429 is a
 *     page that looks finished and is not.
 *   - The top frame draws one progress overlay from counts main aggregates across frames, so a page
 *     whose article lives in an iframe still shows one line rather than one per frame.
 *
 * Nothing here reads or writes a cookie, and the text only leaves through `aster:translate:batch`,
 * which main serves with the provider the app already has configured.
 */
import {
  INPAGE_MARKER,
  MAX_INPAGE_BATCH,
  TRANSLATE_BATCH_CHANNEL,
  TRANSLATE_FRAME_PROGRESS_CHANNEL,
  TRANSLATE_HELLO_CHANNEL,
  TRANSLATE_PROGRESS_CHANNEL,
  TRANSLATE_RUN_CHANNEL,
  TRANSLATE_STOP_CHANNEL,
  isTranslatableFrame,
  progressText,
  sanitizeMarked,
  splitMarked,
  worthSending,
  type TranslateDisplay,
  type TranslateProgress
} from '../shared/inpage-translate'
import { alreadyInTarget, type TranslateInto } from '../main/translate'

export interface PageTranslateIpc {
  send: (channel: string, payload: unknown) => void
  invoke: (channel: string, payload: unknown) => Promise<unknown>
  on: (channel: string, listener: (event: unknown, payload: unknown) => void) => void
}

export interface PageTranslateEnv {
  readonly ipc: PageTranslateIpc
  readonly window: Window
  readonly document: Document
}

/** Tags whose text is never read, and whose contents are never copied into a translation. */
const SKIP: Record<string, true> = {
  SCRIPT: true, STYLE: true, NOSCRIPT: true, TEMPLATE: true, PRE: true, TEXTAREA: true, INPUT: true,
  SELECT: true, OPTION: true, CANVAS: true, VIDEO: true, AUDIO: true, IFRAME: true, OBJECT: true,
  EMBED: true, HEAD: true, SVG: true, MATH: true
}
/** Kept whole inside a paragraph (code, formulas, pictures): a placeholder the model leaves alone. */
const ATOMS: Record<string, true> = { CODE: true, KBD: true, SAMP: true, VAR: true, MATH: true, SVG: true, IMG: true, BR: true }
/** Inline elements a translation carries round its words. */
const WRAPS: Record<string, true> = {
  EM: true, STRONG: true, B: true, I: true, U: true, S: true, MARK: true, SMALL: true, SUP: true, SUB: true,
  DEL: true, INS: true, Q: true, CITE: true, ABBR: true, DFN: true, FONT: true
}
const INLINE_DISPLAY: Record<string, true> = { inline: true, contents: true, ruby: true, 'ruby-text': true }
const SR_ONLY = ['sr-only', 'visually-hidden', 'visuallyhidden', 'screen-reader-text']
const ICON_FONT = /^["']?(material (icons|symbols)|google symbols|font ?awesome|bootstrap-icons|remixicon|icomoon|ionicons)/i
const OUR_ATTR = 'data-aster-translate'

type Container = Element | ShadowRoot

interface Unit {
  readonly parent: Container
  readonly nodes: Node[]
  readonly source: string
  readonly links: Element[]
  readonly atoms: Node[]
  readonly words: string
  /** The marked source split into provider-sized pieces; a unit's translation is their join. */
  parts: string[]
  state: 'queued' | 'sent' | 'done' | 'failed'
  shown: HTMLElement | null
  replaced: Map<Text, string> | null
  hidden: Map<HTMLElement, string> | null
}

interface RunOptions {
  into: TranslateInto
  display: TranslateDisplay
}

let running = false
let generation = 0
let options: RunOptions = { into: '中文', display: 'bilingual' }
let units: Unit[] = []
/** Every unit this run created, including the ones already sent: a stop restores all of them. */
let everyUnit: Unit[] = []
let done = 0
let failed = 0
let total = 0
let observer: MutationObserver | null = null
let scanTimer: number | null = null
/** Nodes already part of a unit; a second scan must not translate the same words twice. */
let claimed = new WeakSet<Node>()
const styles = new WeakMap<Element, CSSStyleDeclaration>()

const isOurs = (node: Node): boolean => {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement
  return element !== null && (element.closest(`[${OUR_ATTR}]`) !== null || element.tagName === 'ASTER-TRANSLATE-UI')
}

const styleOf = (element: Element): CSSStyleDeclaration => {
  let style = styles.get(element)
  if (style === undefined) {
    style = element.ownerDocument.defaultView?.getComputedStyle(element) ?? ({} as CSSStyleDeclaration)
    styles.set(element, style)
  }
  return style
}

const isBlock = (element: Element): boolean => INLINE_DISPLAY[styleOf(element).display] !== true

const skipped = (element: Element): boolean => {
  if (SKIP[element.tagName] === true) return true
  if (element instanceof HTMLElement) {
    if (element.isContentEditable) return true
    if (element.getAttribute('translate') === 'no' || element.classList.contains('notranslate')) return true
    if (SR_ONLY.some((name) => element.classList.contains(name))) return true
    if (element.hidden) return true
  }
  const style = styleOf(element)
  if (style.display === 'none' || style.visibility === 'hidden') return true
  if (ICON_FONT.test(style.fontFamily)) return true
  return false
}

const wraps = (element: Element): boolean => {
  if (element.tagName === 'A') return element.hasAttribute('href')
  if (WRAPS[element.tagName] === true) return true
  return element.tagName === 'SPAN' && (element.hasAttribute('class') || element.hasAttribute('style'))
}

/**
 * Every text run in a container, with its formatting carried as markers.
 *
 * A run ends at a block boundary. The boundary element itself is descended into, so a paragraph
 * inside a div and the text directly inside the div are separate units rather than one.
 */
const collect = (container: Container, into: TranslateInto, out: Unit[]): void => {
  let nodes: Node[] = []
  const flush = (): void => {
    if (nodes.length > 0 && !nodes.every((node) => claimed.has(node))) {
      const unit = buildUnit(container, nodes, into)
      if (unit !== null) out.push(unit)
    }
    for (const node of nodes) claimed.add(node)
    nodes = []
  }
  for (const child of [...container.childNodes]) {
    if (child.nodeType === 1) {
      const element = child as Element
      if (isOurs(element) || skipped(element)) continue
      if (isBlock(element) || element.shadowRoot !== null) {
        flush()
        collect(element, into, out)
        if (element.shadowRoot !== null) collect(element.shadowRoot, into, out)
        continue
      }
      nodes.push(child)
      continue
    }
    if (child.nodeType === 3 && (child.textContent ?? '').trim() !== '') nodes.push(child)
  }
  flush()
}

const buildUnit = (parent: Container, nodes: Node[], into: TranslateInto): Unit | null => {
  const links: Element[] = []
  const atoms: Node[] = []
  let source = ''
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      source += (node.textContent ?? '').replace(/\s+/g, ' ')
      return
    }
    if (node.nodeType !== 1) return
    const element = node as Element
    if (skipped(element)) return
    if (ATOMS[element.tagName] === true) {
      atoms.push(element)
      source += `⟦${atoms.length}⟧`
      return
    }
    if (wraps(element)) {
      links.push(element)
      const index = links.length
      source += `⟦a${index}⟧`
      for (const child of element.childNodes) walk(child)
      source += `⟦/a${index}⟧`
      return
    }
    for (const child of element.childNodes) walk(child)
  }
  for (const node of nodes) walk(node)
  const text = source.trim()
  if (text === '') return null

  const words = text.replace(INPAGE_MARKER, '')
  if (!worthSending(text) || alreadyInTarget(words, into)) return null
  const parts = splitMarked(text)
  return {
    parent,
    nodes,
    source: text,
    links,
    atoms,
    words,
    parts,
    state: 'queued',
    shown: null,
    replaced: null,
    hidden: null
  }
}

const copyOf = <T extends Node>(node: T, deep: boolean): T => {
  const copy = node.cloneNode(deep) as T
  if (copy.nodeType === 1) {
    const element = copy as unknown as Element
    element.removeAttribute('id')
    for (const inner of element.querySelectorAll('[id]')) inner.removeAttribute('id')
    element.removeAttribute(OUR_ATTR)
  }
  return copy
}

/**
 * A translation as nodes: texts, copied atoms, and shallow copies of the links and emphasis that
 * carried it. A marker the model broke is dropped and its words kept - see `sanitizeMarked`.
 */
const nodesOfMarks = (text: string, unit: Unit, doc: Document): Node[] => {
  const root = doc.createDocumentFragment()
  const stack: Node[] = [root]
  const top = (): Node => stack[stack.length - 1] ?? root
  for (const part of text.split(INPAGE_MARKER)) {
    const match = /^⟦(\/?)(a?)(\d+)⟧$/.exec(part)
    if (match === null) {
      if (part !== '') top().appendChild(doc.createTextNode(part))
      continue
    }
    const closing = match[1] === '/'
    const carried = match[2] === 'a'
    const index = Number(match[3])
    if (!carried) {
      const atom = unit.atoms[index - 1]
      if (!closing && atom !== undefined) top().appendChild(copyOf(atom, true))
      continue
    }
    if (closing) {
      if (stack.length > 1) stack.pop()
      continue
    }
    const original = unit.links[index - 1]
    if (original === undefined) continue
    const copy = copyOf(original, false)
    top().appendChild(copy)
    stack.push(copy)
  }
  return [...root.childNodes]
}

const translatedNodes = (unit: Unit, text: string, doc: Document): Node[] => {
  const caps = { links: unit.links.length, atoms: unit.atoms.length }
  return nodesOfMarks(sanitizeMarked(text, caps), unit, doc)
}

/** Where a translation goes: after the run it translates, inside the same parent. */
const anchorOf = (unit: Unit): { parent: Node; after: Node } | null => {
  const last = unit.nodes[unit.nodes.length - 1]
  if (last === undefined) return null
  const parent = last.parentNode
  return parent === null ? null : { parent, after: last }
}

const inlineUnit = (unit: Unit): boolean => {
  if (unit.words.length <= 40) {
    const element = unit.parent instanceof Element ? unit.parent : unit.parent.host
    const tag = element?.tagName ?? ''
    if (tag === 'A' || tag === 'BUTTON' || tag === 'LABEL' || tag === 'TD' || tag === 'TH' || tag === 'DT' || tag === 'SUMMARY') {
      return true
    }
    if (element !== null && styleOf(element).display.startsWith('inline')) return true
  }
  return false
}

const hideOriginal = (unit: Unit): void => {
  const replaced = new Map<Text, string>()
  const hidden = new Map<HTMLElement, string>()
  for (const node of unit.nodes) {
    if (node.nodeType === 3) {
      replaced.set(node as Text, (node as Text).nodeValue ?? '')
      ;(node as Text).nodeValue = ''
    } else if (node.nodeType === 1) {
      const element = node as HTMLElement
      hidden.set(element, element.style.display)
      element.style.display = 'none'
    }
  }
  unit.replaced = replaced
  unit.hidden = hidden
}

const restore = (unit: Unit): void => {
  unit.shown?.remove()
  unit.shown = null
  if (unit.replaced !== null) {
    for (const [node, value] of unit.replaced) node.nodeValue = value
    unit.replaced = null
  }
  if (unit.hidden !== null) {
    for (const [element, display] of unit.hidden) element.style.display = display
    unit.hidden = null
  }
}

const draw = (unit: Unit, text: string): void => {
  const anchor = anchorOf(unit)
  if (anchor === null) return
  const doc = anchor.parent.ownerDocument ?? document
  const span = doc.createElement('SPAN')
  span.setAttribute(OUR_ATTR, '1')
  span.setAttribute('lang', options.into === '中文' ? 'zh' : 'en')
  const inline = inlineUnit(unit)
  if (inline) {
    span.style.marginInlineStart = '.35em'
  } else {
    span.style.display = 'block'
    span.style.marginTop = '.35em'
    span.style.paddingTop = '.3em'
    // System colours, not a palette entry: this span inherits the page's font and must stay legible
    // in both themes without importing the app's stylesheet into an arbitrary site.
    span.style.borderTop = '1px solid color-mix(in srgb, CanvasText 25%, transparent)'
  }
  for (const node of translatedNodes(unit, text, doc)) span.appendChild(node)

  if (options.display === 'replace') hideOriginal(unit)
  unit.replaced ??= null
  anchor.parent.insertBefore(span, anchor.after.nextSibling)
  unit.shown = span
}

const drawFailure = (unit: Unit, reason: string): void => {
  const anchor = anchorOf(unit)
  if (anchor === null) return
  const doc = anchor.parent.ownerDocument ?? document
  const span = doc.createElement('SPAN')
  span.setAttribute(OUR_ATTR, '1')
  span.setAttribute('data-aster-translate-error', '1')
  span.style.display = 'inline-block'
  span.style.marginTop = '.3em'
  span.style.fontSize = '.85em'
  span.style.opacity = '.8'
  span.style.textDecoration = 'underline dotted'
  span.textContent = reason
  const retry = doc.createElement('BUTTON') as HTMLButtonElement
  retry.type = 'button'
  retry.textContent = options.into === '中文' ? '重试' : 'Retry'
  retry.style.marginInlineStart = '.4em'
  retry.style.fontSize = 'inherit'
  retry.addEventListener('click', () => {
    span.remove()
    unit.shown = null
    unit.state = 'queued'
    failed = Math.max(0, failed - 1)
    units.push(unit)
    void pump(doc.defaultView)
  })
  span.appendChild(retry)
  // An error never removes the original: the person keeps what the page actually said.
  if (unit.replaced !== null) {
    for (const [node, value] of unit.replaced) node.nodeValue = value
    unit.replaced = null
  }
  if (unit.hidden !== null) {
    for (const [element, display] of unit.hidden) element.style.display = display
    unit.hidden = null
  }
  anchor.parent.insertBefore(span, anchor.after.nextSibling)
  unit.shown = span
}

const report = (): void => {
  const progress: TranslateProgress = { done, total, failed, running }
  ipc.send(TRANSLATE_FRAME_PROGRESS_CHANNEL, progress)
}

/** One batch of units, sent as their parts in order. */
const sendBatch = async (win: Window, batch: Unit[]): Promise<void> => {
  const mine = generation
  const texts: string[] = []
  const spans: Array<{ unit: Unit; from: number; count: number }> = []
  for (const unit of batch) {
    spans.push({ unit, from: texts.length, count: unit.parts.length })
    for (const part of unit.parts) texts.push(part)
  }
  let results: Array<{ translated?: string; error?: string }> = []
  try {
    const answer = await ipc.invoke(TRANSLATE_BATCH_CHANNEL, { texts, into: options.into })
    if (Array.isArray(answer)) results = answer as typeof results
  } catch {
    results = []
  }
  // A stop arrived while this batch was out: its answer belongs to a page that is no longer translated.
  if (mine !== generation) return
  for (const span of spans) {
    const own = results.slice(span.from, span.from + span.count)
    if (own.length !== span.count || own.some((entry) => typeof entry?.translated !== 'string')) {
      span.unit.state = 'failed'
      failed += 1
      done += 1
      const reason = own.find((entry) => entry?.error !== undefined)?.error
      drawFailure(span.unit, reason === undefined || reason === '' ? (options.into === '中文' ? '翻译失败' : 'Translation failed') : shortReason(reason))
    } else {
      span.unit.state = 'done'
      done += 1
      draw(span.unit, own.map((entry) => entry.translated ?? '').join('\n'))
    }
    report()
  }
}

/** A provider's error, short enough to sit inside a paragraph without becoming the page. */
const shortReason = (reason: string): string => (reason.length > 120 ? `${reason.slice(0, 117)}…` : reason)

/** Send queued units, a couple of batches at a time, until the queue is empty. */
const pump = async (win: Window | null): Promise<void> => {
  if (win === null) return
  const mine = generation
  let active = 0
  const { promise, resolve } = Promise.withResolvers<void>()
  const next = (): void => {
      if (mine !== generation) return resolve()
      const batch: Unit[] = []
      let texts = 0
      while (units.length > 0 && batch.length < MAX_INPAGE_BATCH) {
        const unit = units[0]
        if (unit === undefined) break
        if (texts + unit.parts.length > MAX_INPAGE_BATCH && batch.length > 0) break
        units.shift()
        if (unit.state !== 'queued') continue
        unit.state = 'sent'
        texts += unit.parts.length
        batch.push(unit)
      }
      if (batch.length === 0) {
        if (active === 0) {
          running = false
          report()
          resolve()
        }
        return
      }
      active += 1
      void sendBatch(win, batch).finally(() => {
        active -= 1
        if (units.length === 0 && active === 0) {
          running = false
          report()
          resolve()
        } else next()
      })
    }
  next()
  next()
  await promise
}

const scan = (root: Container, into: TranslateInto): Unit[] => {
  const found: Unit[] = []
  collect(root, into, found)
  return found.filter((unit) => unit.nodes.length > 0)
}

const start = (payload: unknown, win: Window): void => {
  if (!isTranslatableFrame(win.location.href)) return
  const record = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  options = {
    into: record.into === '英文' ? '英文' : '中文',
    display: record.display === 'replace' ? 'replace' : 'bilingual'
  }
  generation += 1
  stopRendering()
  // A second run (or a retranslation) must see every node again: the set only prevents duplicates
  // inside one run's own mutation rescans.
  claimed = new WeakSet<Node>()
  running = true
  done = 0
  failed = 0
  total = 0
  units = []
  everyUnit = []
  for (const unit of scan(win.document.body ?? win.document.documentElement, options.into)) {
    units.push(unit)
    everyUnit.push(unit)
  }
  total = units.length
  report()
  observe(win)
  void pump(win)
}

const stopRendering = (): void => {
  observer?.disconnect()
  observer = null
  if (scanTimer !== null) {
    clearTimeout(scanTimer)
    scanTimer = null
  }
  for (const unit of everyUnit) restore(unit)
  units = []
  everyUnit = []
}

const stop = (win: Window): void => {
  generation += 1
  running = false
  stopRendering()
  done = 0
  failed = 0
  total = 0
  report()
  hideOverlay(win)
}

/** Follow a page that adds text after it loaded (a feed, a single-page app). */
const observe = (win: Window): void => {
  const doc = win.document
  if (doc.body === null) return
  observer = new MutationObserver((records) => {
    if (!running) return
    let added = false
    for (const record of records) {
      if (isOurs(record.target)) continue
      if (record.type === 'childList' && record.addedNodes.length > 0) added = true
    }
    if (!added) return
    if (scanTimer !== null) clearTimeout(scanTimer)
    scanTimer = win.setTimeout(() => {
      scanTimer = null
      if (!running) return
      const fresh = scan(doc.body ?? doc.documentElement, options.into).filter((unit) => unit.state === 'queued')
      if (fresh.length === 0) return
      for (const unit of fresh) {
        units.push(unit)
        everyUnit.push(unit)
      }
      total += fresh.length
      report()
      void pump(win)
    }, 500)
  })
  observer.observe(doc.body, { childList: true, subtree: true, characterData: false })
}

// ── The overlay ────────────────────────────────────────────────────────────────

let overlayHost: HTMLElement | null = null
let overlayText: Text | null = null
let hideTimer: number | null = null

const overlay = (win: Window): void => {
  if (overlayHost !== null) return
  const doc = win.document
  overlayHost = doc.createElement('ASTER-TRANSLATE-UI')
  overlayHost.setAttribute('data-aster-translate-ui', '1')
  overlayHost.style.cssText =
    'position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none;font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif'
  const shadow = overlayHost.attachShadow({ mode: 'open' })
  const pill = doc.createElement('div')
  // Canvas/CanvasText are the system's own pair: legible over any page in either theme, with no
  // colour of this app's baked into a site it does not own.
  pill.style.cssText =
    'background:Canvas;color:CanvasText;padding:6px 12px;border-radius:999px;border:1px solid color-mix(in srgb, CanvasText 20%, transparent);box-shadow:0 2px 12px color-mix(in srgb, CanvasText 28%, transparent);opacity:0;transition:opacity .18s'
  overlayText = doc.createTextNode('')
  pill.appendChild(overlayText)
  shadow.appendChild(pill)
  ;(doc.body ?? doc.documentElement).appendChild(overlayHost)
}

const showOverlay = (win: Window, text: string): void => {
  overlay(win)
  if (overlayHost === null || overlayText === null) return
  overlayText.nodeValue = text
  const pill = overlayHost.shadowRoot?.firstElementChild as HTMLElement | null
  if (pill !== null) pill.style.opacity = '1'
  if (hideTimer !== null) {
    win.clearTimeout(hideTimer)
    hideTimer = null
  }
}

const hideOverlay = (win: Window): void => {
  if (overlayHost === null) return
  const pill = overlayHost.shadowRoot?.firstElementChild as HTMLElement | null
  if (pill !== null) pill.style.opacity = '0'
  win.clearTimeout(hideTimer ?? 0)
  hideTimer = win.setTimeout(() => {
    hideTimer = null
    overlayHost?.remove()
    overlayHost = null
    overlayText = null
  }, 2500)
}

const showProgress = (payload: unknown, win: Window): void => {
  const record = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  if (typeof record.error === 'string' && record.error !== '') {
    showOverlay(win, record.error)
    hideTimer = win.setTimeout(() => hideOverlay(win), 6000)
    return
  }
  const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  const progress: TranslateProgress = {
    done: number(record.done),
    total: number(record.total),
    failed: number(record.failed),
    running: record.running === true
  }
  showOverlay(win, progressText(progress, documentLanguage()))
  if (!progress.running) hideOverlay(win)
}

const documentLanguage = (): 'zh-CN' | 'en' => (options.into === '英文' ? 'en' : 'zh-CN')

// ── Installation ───────────────────────────────────────────────────────────────

let ipc: PageTranslateIpc

/**
 * Installed from the page preload only for http(s) documents. A generated `aster://` page, an
 * extension's popup and a DevTools document are not pages this translator may read or rewrite.
 */
export const installPageTranslate = (env: PageTranslateEnv): void => {
  const href = env.window.location?.href ?? ''
  if (!isTranslatableFrame(href)) return
  ipc = env.ipc
  ipc.on(TRANSLATE_RUN_CHANNEL, (_event, payload) => start(payload, env.window))
  ipc.on(TRANSLATE_STOP_CHANNEL, () => stop(env.window))
  ipc.on(TRANSLATE_PROGRESS_CHANNEL, (_event, payload) => showProgress(payload, env.window))
  // A frame that loaded after its tab started translating asks for the run itself; main answers only
  // when the tab is still translated, so an idle page never starts by accident.
  ipc.send(TRANSLATE_HELLO_CHANNEL, null)
}

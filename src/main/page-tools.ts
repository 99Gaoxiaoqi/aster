import type { WebContents, WebFrameMain } from 'electron'
import type { CreateTabOptions, TabInfo } from '../shared/types'
import { EXTRACT_SCRIPT, readable, type ReaderResult } from './reader'
import { isTranslatablePage, selectionProblem, type TranslateInto } from './translate'
import {
  batchBlocks,
  buildBlockSource,
  detectDocumentLanguage,
  languageIsTarget,
  normalizeSiteList,
  siteMatches,
  siteOfUrl,
  writebackPlan,
  type BlockItem,
  type RawBlock
} from './page-translate-model'
import {
  applyWritebackScript,
  collectScript,
  hideOverlayScript,
  overlayScript,
  pageTranslateLabels,
  restoreScript,
  type FrameWriteback
} from './page-translate-script'

/** What `screenshotTab` hands back, including the capture's own pixel size. */
export interface TabScreenshotResult {
  tabId: number
  title: string
  url: string
  dataUrl: string
  width: number
  height: number
}

/**
 * What in-page translation needs from the owner: the configured model, the two site rules, and the
 * words of the interface. Injected the same way as the other sinks so the module stays testable and
 * the key never enters it.
 */
export interface PageTranslateHost {
  readonly ready: () => boolean
  readonly target: () => TranslateInto
  readonly translate: (texts: readonly string[], into: TranslateInto) => Promise<readonly (string | null)[]>
  readonly sites: () => { auto: string[]; never: string[] }
  readonly setSites: (patch: { auto?: readonly string[]; never?: readonly string[] }) => {
    auto: string[]
    never: string[]
  }
  readonly language: () => 'zh-CN' | 'en'
}

/**
 * The tab as these tools see it. A narrow view on purpose: the module reads five members and never
 * holds a `TabRecord` or the tab map, so nothing here can reach the rest of the manager's state.
 */
export interface PageRecord {
  readonly id: number
  readonly title: string
  readonly url: string
  readonly private: boolean
  /** The host object, not our type: a fake in a test is four functions. */
  readonly webContents: WebContents
}

/** What the page tools need from the manager. Three members, because the rest moved with the code. */
export interface PagePort {
  /** The tab, or the active one when `id` is undefined - the shape `recordFor` had. */
  record(id?: number): PageRecord | undefined
  /** Who may capture what. Policy stays in the manager; this module only asks. */
  accessibleToAgent(id: number): boolean
  /** The one write this module makes to the tab list. `CreateTabOptions`: never a page-opened contents. */
  createTab(options: CreateTabOptions): TabInfo
}

/** A single block larger than this is a document, not a paragraph; it stays in the original. */
const MAX_BLOCK_CHARS = 12_000

interface CollectedPage {
  readonly lang: string
  readonly sample: string
  readonly blocks: RawBlock[]
}

const numberPath = (value: unknown): number[] | null =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'number' && Number.isInteger(entry) && entry >= 0)
    ? (value as number[])
    : null

const blockItem = (raw: unknown): BlockItem | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const item = raw as Record<string, unknown>
  const path = numberPath(item.p)
  if (path === null) return null
  if (item.k === 't' && typeof item.v === 'string') return { kind: 'text', path, text: item.v }
  if ((item.k === 'o' || item.k === 'c' || item.k === 'a') && typeof item.tag === 'string') {
    return item.k === 'o'
      ? { kind: 'open', path, tag: item.tag }
      : item.k === 'c'
        ? { kind: 'close', path, tag: item.tag }
        : { kind: 'atom', path, tag: item.tag }
  }
  return null
}

/** What the injected collector returned, checked rather than trusted: a page can redefine anything. */
const collectedPage = (raw: unknown): CollectedPage | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.blocks)) return null
  const blocks: RawBlock[] = []
  for (const candidate of record.blocks) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const block = candidate as Record<string, unknown>
    const root = numberPath(block.root)
    if (root === null || !Array.isArray(block.items)) continue
    const items = block.items.map(blockItem).filter((item): item is BlockItem => item !== null)
    if (items.length > 0) blocks.push({ root, items })
  }
  return {
    lang: typeof record.lang === 'string' ? record.lang : '',
    sample: typeof record.sample === 'string' ? record.sample : '',
    blocks
  }
}

/**
 * The page tools: capture, reading mode, and in-page translation.
 *
 * They were the tail of `BrowserManager` (#163). Every one of them needs a tab and a webContents and
 * nothing else from the manager, which is why three port members were enough to move 390 lines.
 */
export class PageTools {
  private readonly readerResults = new Map<number, ReaderResult>()
  private readerKey = 0
  /** In-page translation: the model side, the site rules, and which run owns each tab. */
  private translateHost: PageTranslateHost | null = null
  private readonly translateRuns = new Map<number, number>()
  private readonly translateBusy = new Set<number>()

  constructor(private readonly port: PagePort) {}

  async screenshotTab(id?: number): Promise<TabScreenshotResult> {
    const record = this.port.record(id)
    if (!record || !this.port.accessibleToAgent(record.id)) {
      throw new Error('The agent may capture only its active tab or its own agent tabs.')
    }
    const image = await record.webContents.capturePage()
    const dataUrl = image.toDataURL()
    // The size travels with the capture: `screenshot-policy` has a pixel limit, and that rule read 0x0 for
    // every capture because this object never carried the dimensions - so it was correct and could never
    // fire. An input defect, which is why the module's tests stayed green.
    const size = image.getSize()
    return { tabId: record.id, title: record.title, url: record.url, dataUrl, width: size.width, height: size.height }
  }

  /**
   * A small picture of a tab, for the preview that appears when the mouse rests on it.
   *
   * Scaled down here rather than in the renderer: a full-window capture is several megabytes of
   * base64 crossing the bridge per hover, and the preview is 320 pixels wide. Capturing a hidden tab
   * is allowed on purpose - the whole point of a preview is to show a tab you cannot see.
   */
  /**
   * Translate the page's current selection, and open the result as its own tab.
   *
   * The text never crosses the bridge: it is read here, sent to the provider from here, and the
   * answer is rendered as a page the user can keep, copy or close. A panel would have been the
   * obvious shape and the wrong one - it would sit under the native view like every other overlay.
   */
  /**
   * Open the current tab's article in reading mode.
   *
   * The extraction script runs in the page (isolated world, so a page that redefines `document`
   * cannot reach it), the answer is validated here, and the result becomes its own tab. A page with
   * no article gets a sentence rather than an empty reader.
   */
  async openReader(id?: number): Promise<boolean> {
    const record = this.port.record(id)
    if (record === undefined) return false
    const wc = record.webContents
    if (wc.isDestroyed()) return false
    const url = wc.getURL()

    let raw: unknown = null
    try {
      raw = await wc.executeJavaScript(EXTRACT_SCRIPT, true)
    } catch (error) {
      raw = null
    }

    const outcome = readable(raw)
    if (!outcome.ok) {
      this.port.createTab({ url: `aster://reader?state=empty&reason=${encodeURIComponent(outcome.reason)}` })
      return true
    }
    const key = this.readerKey += 1
    this.readerResults.set(key, { ...outcome.value, url })
    // Bounded: reading mode is a comparison tool, not a library. Twenty is more than a person reads
    // side by side, and the map is only here so the text does not have to fit in a url.
    while (this.readerResults.size > 20) {
      const oldest = this.readerResults.keys().next().value
      if (oldest === undefined) break
      this.readerResults.delete(oldest)
    }
    this.port.createTab({ url: `aster://reader?id=${key}` })
    return true
  }

  /** The article behind `aster://reader?id=N`, or undefined once it has been evicted. */
  readerArticle(id: number): ReaderResult | undefined {
    return this.readerResults.get(id)
  }

  /** Where in-page translation gets its model and site rules. Null in a manager built by a test. */
  setTranslateHost(host: PageTranslateHost | null): void {
    this.translateHost = host
  }

  /** The http(s) frames a page has now: main first, then its descendants, in document order. */
  private httpFrames(wc: WebContents): WebFrameMain[] {
    const frames: WebFrameMain[] = []
    const walk = (frame: WebFrameMain | null): void => {
      if (frame === null) return
      try {
        if (frame.isDestroyed()) return
        if (isTranslatablePage(frame.url)) frames.push(frame)
        for (const child of frame.frames) walk(child)
      } catch {
        // A frame detached while it was being read is not a page to translate.
      }
    }
    try {
      walk(wc.mainFrame)
    } catch {
      // A destroyed webContents has no main frame; the caller already checked, but a page can close
      // between the check and this line.
    }
    return frames
  }

  private async pageOverlay(
    wc: WebContents,
    text: string,
    tone: 'progress' | 'done' | 'error',
    autoHideMs = 0
  ): Promise<void> {
    if (wc.isDestroyed()) return
    await wc.executeJavaScript(overlayScript(text, tone, autoHideMs), false).catch(() => undefined)
  }

  private translationAlive(record: PageRecord, run: number): boolean {
    return this.translateRuns.get(record.id) === run && !record.webContents.isDestroyed()
  }

  /**
   * Translate the tab's page in place: collect block text from every http(s) frame, send it in
   * batches, write each block's answer back into the text nodes it came from, and leave a block in
   * its original language when its own answer failed.
   *
   * `byUser` is the difference between "this site should be translated from now on" and "a rule said
   * to". A manual translation records the site; an automatic one refuses before touching the page
   * when the site is not on that list, so a navigation can never spend a model call on a site nobody
   * asked about.
   */
  async translatePage(id?: number, byUser = true): Promise<boolean> {
    const record = this.port.record(id)
    if (record === undefined) return false
    const wc = record.webContents
    if (wc.isDestroyed()) return false
    if (!isTranslatablePage(wc.getURL())) return false
    const host = this.translateHost
    if (host === null) return false
    const labels = pageTranslateLabels(host.language())
    if (!host.ready()) {
      await this.pageOverlay(wc, labels.noProvider, 'error', 4000)
      return false
    }
    if (this.translateBusy.has(record.id)) return true
    const site = siteOfUrl(wc.getURL())
    const sites = host.sites()
    if (!byUser && (site === null || siteMatches(site, sites.never) || !siteMatches(site, sites.auto))) {
      return false
    }

    this.translateBusy.add(record.id)
    const run = (this.translateRuns.get(record.id) ?? 0) + 1
    this.translateRuns.set(record.id, run)
    const into = host.target()
    try {
      const frames = this.httpFrames(wc)
      const collected: Array<{ frame: WebFrameMain; page: CollectedPage }> = []
      for (const frame of frames) {
        let raw: unknown = null
        try {
          raw = await frame.executeJavaScript(collectScript(), false)
        } catch {
          raw = null
        }
        const page = collectedPage(raw)
        if (page !== null) collected.push({ frame, page })
      }
      if (!this.translationAlive(record, run)) return true
      if (collected.length === 0) {
        await this.pageOverlay(wc, labels.nothing, 'done', 2500)
        return true
      }

      const main = collected.find((entry) => entry.frame === wc.mainFrame) ?? collected[0]
      const language = main === undefined ? 'other' : detectDocumentLanguage(main.page.sample, main.page.lang)
      if (languageIsTarget(language, into)) {
        await this.pageOverlay(wc, labels.already, 'done', 2500)
        return true
      }

      interface RunBlock {
        readonly source: string
        readonly frameIndex: number
        readonly block: RawBlock
      }
      const blocks: RunBlock[] = []
      let skipped = 0
      collected.forEach((entry, frameIndex) => {
        for (const block of entry.page.blocks) {
          const built = buildBlockSource(block.items)
          // A block of images only has no text to send; an oversized one is a document, not a
          // paragraph, and cutting it would be the only translation worse than none.
          if (built.textCount === 0 || built.source.trim() === '') continue
          if (built.source.length > MAX_BLOCK_CHARS) {
            skipped += 1
            continue
          }
          blocks.push({ source: built.source, frameIndex, block })
        }
      })
      const total = blocks.length + skipped
      if (blocks.length === 0) {
        await this.pageOverlay(wc, skipped === 0 ? labels.nothing : labels.doneFailed(skipped, total), skipped === 0 ? 'done' : 'error', 3000)
        return true
      }

      if (byUser && site !== null) {
        const current = host.sites()
        if (!siteMatches(site, current.auto) || siteMatches(site, current.never)) {
          host.setSites({
            auto: [...current.auto, site],
            never: current.never.filter((entry) => !siteMatches(site, [entry]))
          })
        }
      }

      await this.pageOverlay(wc, labels.working(skipped, total), 'progress')
      const perFrame = new Map<number, FrameWriteback[]>()
      let done = skipped
      let failed = skipped
      for (const batch of batchBlocks(blocks.map((block, index) => ({ id: String(index), source: block.source })))) {
        if (!this.translationAlive(record, run)) return true
        let answers: readonly (string | null)[] = []
        try {
          answers = await host.translate(
            batch.map((entry) => entry.source),
            into
          )
        } catch {
          answers = []
        }
        batch.forEach((entry, index) => {
          const block = blocks[Number(entry.id)]
          if (block === undefined) {
            failed += 1
            return
          }
          const answer = answers[index] ?? null
          if (answer === null) {
            failed += 1
            return
          }
          const plan = writebackPlan(block.block.items, answer)
          if (plan === null) {
            failed += 1
            return
          }
          if (!plan.complete) failed += 1
          const list = perFrame.get(block.frameIndex) ?? []
          list.push({ root: block.block.root, texts: plan.replacements })
          perFrame.set(block.frameIndex, list)
        })
        done += batch.length
        await this.pageOverlay(wc, labels.working(Math.min(done, total), total), 'progress')
      }
      if (!this.translationAlive(record, run)) return true

      for (const [frameIndex, entries] of perFrame) {
        const frame = collected[frameIndex]?.frame
        if (frame === undefined) continue
        try {
          if (!frame.isDestroyed()) await frame.executeJavaScript(applyWritebackScript(entries), false)
        } catch {
          // The frame navigated between collection and writeback. Its blocks stay original by the
          // time the new document is there anyway.
        }
      }
      const failureText = failed === 0 ? labels.done() : labels.doneFailed(failed, Math.max(total, failed))
      await this.pageOverlay(wc, failureText, failed === 0 ? 'done' : 'error', 3500)
      return true
    } finally {
      this.translateBusy.delete(record.id)
    }
  }

  /** Back to the page's own text. Bumping the run stops a batch loop still waiting on the model. */
  async showOriginal(id?: number): Promise<boolean> {
    const record = this.port.record(id)
    if (record === undefined) return false
    const wc = record.webContents
    if (wc.isDestroyed()) return false
    this.translateRuns.set(record.id, (this.translateRuns.get(record.id) ?? 0) + 1)
    this.translateBusy.delete(record.id)
    for (const frame of this.httpFrames(wc)) {
      try {
        if (!frame.isDestroyed()) await frame.executeJavaScript(restoreScript(), false)
      } catch {
        // A frame that is gone has nothing to restore.
      }
    }
    if (!wc.isDestroyed()) await wc.executeJavaScript(hideOverlayScript(), false).catch(() => undefined)
    return true
  }

  /**
   * The site switch: on means "translate this site's pages automatically", off means "never without
   * asking". Turning it off also puts the current page back, because a switch that leaves the screen
   * unchanged reads as broken.
   */
  async toggleSiteTranslation(id?: number): Promise<boolean> {
    const record = this.port.record(id)
    if (record === undefined) return false
    const host = this.translateHost
    const site = siteOfUrl(record.webContents.getURL())
    if (host === null || site === null) return false
    const sites = host.sites()
    const blocked = siteMatches(site, sites.never)
    host.setSites({
      auto: blocked
        ? normalizeSiteList([...sites.auto, site])
        : sites.auto.filter((entry) => !siteMatches(site, [entry])),
      never: blocked
        ? sites.never.filter((entry) => !siteMatches(site, [entry]))
        : normalizeSiteList([...sites.never, site])
    })
    if (!blocked) await this.showOriginal(record.id)
    return true
  }

  /** A page finished loading on a site that was translated by hand before: translate it again. */
  maybeAutoTranslate(id: number): void {
    const record = this.port.record(id)
    if (record === undefined || record.private) return
    const host = this.translateHost
    if (host === null || !host.ready()) return
    const url = record.webContents.getURL()
    if (!isTranslatablePage(url)) return
    const site = siteOfUrl(url)
    if (site === null) return
    const sites = host.sites()
    if (siteMatches(site, sites.never) || !siteMatches(site, sites.auto)) return
    void this.translatePage(id, false)
  }

  async translateSelection(id: number): Promise<void> {
    const record = this.port.record(id)
    if (record === undefined) return
    const wc = record.webContents
    if (wc.isDestroyed()) return
    // The same scope as the whole page: a selection in a generated page is text that is already ours,
    // and reading it would only produce an error to log. The command does nothing, quietly.
    if (!isTranslatablePage(wc.getURL())) return
    let text = ''
    try {
      text = (await wc.executeJavaScript('window.getSelection() ? window.getSelection().toString() : ""')) as string
    } catch {
      text = ''
    }
    this.openSelectionTranslation(text)
  }

  /**
   * The tab the selection bar's "translate" button opens.
   *
   * The bar already carries the text it was drawn over, so this does not read the page again: a click
   * on the bar can clear the selection before the message reaches main, and re-reading would then
   * translate nothing or the wrong thing. The caller owns the scope check (a real https page).
   */
  openSelectionTranslation(text: string): void {
    const problem = selectionProblem(text)
    if (problem !== null) {
      this.port.createTab({ url: `aster://translate?state=empty&reason=${encodeURIComponent(problem)}` })
      return
    }
    this.port.createTab({ url: `aster://translate?state=pending&text=${encodeURIComponent(text.trim())}` })
  }

  /** Stop the highlight, and say which flavour: clearing leaves the selection on the match. */
  stopFindInPage(action: 'clearSelection' | 'keepSelection' | 'activateSelection'): void {
    const active = this.port.record()
    const wc = active?.webContents
    if (wc === undefined || wc.isDestroyed()) return
    wc.stopFindInPage(action)
  }

  /** The webContents a find request should run on, or null when no page is showing. */
  activeWebContents(): Electron.WebContents | null {
    const active = this.port.record()
    const wc = active?.webContents
    return wc === undefined || wc.isDestroyed() ? null : wc
  }

  async peekCapture(id: number): Promise<{ tabId: number; dataUrl: string } | null> {
    const record = this.port.record(id)
    if (!record || record.webContents.isDestroyed()) return null
    try {
      const image = await record.webContents.capturePage()
      const size = image.getSize()
      if (size.width === 0 || size.height === 0) return null
      const scaled = image.resize({ width: Math.min(320, size.width), quality: 'good' })
      return { tabId: id, dataUrl: scaled.toDataURL() }
    } catch {
      // A tab that is mid-navigation can refuse to be captured. No preview is a fine answer.
      return null
    }
  }
}

/**
 * Whole-page translation, in the page.
 *
 * The engine that walks the DOM lives in the page's preload (`src/preload/translate-page.ts`); this
 * file is the part that cannot live there: it knows which frames may be translated, what site rules
 * say, how many frames are still working, and how to turn a page's blocks into provider requests.
 *
 * Two decisions are visible here and worth naming:
 *
 *   One frame at a time is not this file's job either: every http(s) frame is told to translate its
 *   own document, because a page's article may be entirely inside an iframe. The top frame draws one
 *   overlay from counts this file aggregates, so the person sees one progress line rather than one
 *   per frame.
 *
 *   A rule is checked at navigation, not at creation. A site added to "never" while its page is open
 *   stops that page too; the alternative makes a switch look like it only applies tomorrow.
 */
import type { WebContents } from 'electron'
import type { Settings, TranslateSettings } from '../shared/types'
import {
  MAX_INPAGE_BATCH,
  MAX_INPAGE_BLOCK_CHARS,
  TRANSLATE_PROGRESS_CHANNEL,
  TRANSLATE_RUN_CHANNEL,
  TRANSLATE_STOP_CHANNEL,
  isTranslatableFrame,
  ruleForSite,
  siteKey,
  type TranslateProgress
} from '../shared/inpage-translate'
import type { TranslateInto } from './translate'
import type { TranslationService } from './translate-service'

export interface PageTranslatorHost {
  settings(): Settings
  saveTranslate(patch: Partial<TranslateSettings>): TranslateSettings
  /** What interface language implies translation into. */
  into(): TranslateInto
  /** "The translator gave no translation.", in the interface language. */
  noAnswer(): string
  /** Open a site in a tab (a notification's click, not used here yet but kept beside the host). */
  openSite(url: string): void
}

type TabState = {
  readonly wc: WebContents
  url: string
  site: string
  suppressed: boolean
  state: 'idle' | 'working' | 'translated'
  /** A navigation asked for automatic translation; consumed at `dom-ready`. */
  autoPending: boolean
  /** Per frame: what its own document reported. Key: processId:routingId. */
  readonly frames: Map<string, TranslateProgress>
}

const frameKey = (frame: { processId: number; routingId: number }): string => `${frame.processId}:${frame.routingId}`

export class PageTranslator {
  private readonly tabs = new Map<number, TabState>()

  constructor(
    private readonly host: PageTranslatorHost,
    private readonly service: TranslationService
  ) {}

  /** Watch a tab's frames for navigation. Translation only starts when asked, or by a site rule. */
  watchTab(wc: WebContents): void {
    if (this.tabs.has(wc.id)) return
    const state: TabState = {
      wc,
      url: wc.getURL(),
      site: siteKey(wc.getURL()),
      suppressed: false,
      state: 'idle',
      autoPending: false,
      frames: new Map()
    }
    this.tabs.set(wc.id, state)
    const navigate = (url: string): void => {
      if (!isTranslatableFrame(url)) {
        state.url = url
        state.site = ''
        state.autoPending = false
        state.state = 'idle'
        state.frames.clear()
        return
      }
      state.url = url
      state.site = siteKey(url)
      state.suppressed = false
      state.state = 'idle'
      state.frames.clear()
      state.autoPending = ruleForSite(url, this.host.settings().translate) === 'always'
    }
    wc.on('did-navigate', (_event, url) => navigate(url))
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) navigate(url)
    })
    wc.on('dom-ready', () => {
      if (!state.autoPending) return
      state.autoPending = false
      void this.start(state, true)
    })
    wc.once('destroyed', () => this.tabs.delete(wc.id))
  }

  /**
   * Ctrl+Shift+T's whole-page command: translate now, or put the original back.
   *
   * A page mid-translation stops rather than starting over: a second click is a request to undo what
   * the first one did, and a half-translated page with the original hidden is the state that request
   * is trying to leave.
   */
  toggle(wc: WebContents): boolean {
    const state = this.tabs.get(wc.id) ?? this.watched(wc)
    if (state.state !== 'idle') {
      this.stop(state)
      return true
    }
    return this.start(state, false)
  }

  /** Stop translating this tab's current page, and leave the original visible. */
  showOriginal(wc: WebContents): void {
    const state = this.tabs.get(wc.id)
    if (state !== undefined) this.stop(state)
  }

  /** This page only: no automatic translation until it navigates. */
  suppress(wc: WebContents): void {
    const state = this.tabs.get(wc.id) ?? this.watched(wc)
    state.suppressed = true
    this.stop(state)
  }

  /** Remember a site rule and apply it to the page on screen now. */
  setSiteRule(wc: WebContents, rule: 'always' | 'never' | null): TranslateSettings {
    const current = this.host.settings().translate
    const site = siteKey(wc.getURL())
    if (site === '') return current
    const without = (list: readonly string[]): string[] => list.filter((entry) => entry !== site)
    const saved = this.host.saveTranslate({
      always: rule === 'always' ? [...without(current.always), site] : without(current.always),
      never: rule === 'never' ? [...without(current.never), site] : without(current.never)
    })
    const state = this.tabs.get(wc.id) ?? this.watched(wc)
    if (rule === 'never') this.stop(state)
    else if (rule === 'always') void this.start(state, true)
    return saved
  }

  /**
   * A frame that loaded after the run began. Its document was not there when the command went out, so
   * it gets one now - but only while the tab is translated, or the page would start on a stale hello.
   */
  hello(wc: WebContents, frame: { processId: number; routingId: number; send: (channel: string, ...args: unknown[]) => void }): void {
    const state = this.tabs.get(wc.id)
    if (state === undefined || state.state === 'idle' || state.suppressed) return
    try {
      frame.send(TRANSLATE_RUN_CHANNEL, {
        into: this.host.into(),
        display: this.host.settings().translate.display
      })
    } catch {
      // The frame went away while the hello was in flight.
    }
  }

  /** A frame's own progress. The top frame's overlay reads the sum. */
  noteProgress(wc: WebContents, frame: { processId: number; routingId: number }, update: unknown): void {
    const state = this.tabs.get(wc.id)
    if (state === undefined) return
    const parsed = parseProgress(update)
    if (parsed === null) return
    state.frames.set(frameKey(frame), parsed)
    if (state.state === 'working') {
      const values = [...state.frames.values()]
      if (values.length > 0 && !values.some((value) => value.running)) {
        const done = values.reduce((sum, value) => sum + value.done, 0)
        state.state = done > 0 ? 'translated' : 'idle'
      }
    }
    this.publishProgress(state)
  }

  /** A batch of blocks from one frame, answered in the same order. */
  async translate(texts: unknown, into: unknown): Promise<Array<{ translated?: string; error?: string }>> {
    // One unit may arrive as several provider-sized parts; the count is per request, not per block.
    if (!Array.isArray(texts) || texts.length === 0 || texts.length > MAX_INPAGE_BATCH * 4) return []
    const blocks: string[] = []
    for (const text of texts) {
      // `splitMarked` lets one huge carried element run past its target rather than break its markup,
      // so a part may be up to twice the limit (its hard fallback).
      if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_INPAGE_BLOCK_CHARS * 2) return []
      blocks.push(text)
    }
    const target: TranslateInto = into === '英文' ? '英文' : into === '中文' ? '中文' : this.host.into()
    const outcomes = await this.service.batch(blocks, target, this.host.noAnswer())
    return outcomes.map((outcome) =>
      outcome.translated === undefined
        ? { ...(outcome.error === undefined ? {} : { error: outcome.error }) }
        : { translated: outcome.translated }
    )
  }

  private watched(wc: WebContents): TabState {
    this.watchTab(wc)
    const state = this.tabs.get(wc.id)
    if (state === undefined) throw new Error('the page could not be watched')
    return state
  }

  private start(state: TabState, auto: boolean): boolean {
    const url = state.wc.getURL()
    if (!isTranslatableFrame(url) || state.wc.isDestroyed()) return false
    if (state.suppressed) return false
    if (auto && ruleForSite(url, this.host.settings().translate) === 'never') return false
    if (!this.service.ready()) {
      this.overlayError(state, this.host.noAnswer())
      return false
    }
    // Starting over: every frame is asked again, and the old progress is not part of the new run.
    state.frames.clear()
    state.state = 'working'
    const payload = {
      into: this.host.into(),
      display: this.host.settings().translate.display
    }
    for (const frame of framesOf(state.wc)) {
      try {
        frame.send(TRANSLATE_RUN_CHANNEL, payload)
      } catch {
        // A frame that went away between enumeration and send is not a failure of the page.
      }
    }
    return true
  }

  private stop(state: TabState): void {
    state.state = 'idle'
    state.frames.clear()
    for (const frame of framesOf(state.wc)) {
      try {
        frame.send(TRANSLATE_STOP_CHANNEL)
      } catch {
        // Same as start: a frame that is gone has nothing to restore.
      }
    }
    this.publishProgress(state)
  }

  private overlayError(state: TabState, reason: string): void {
    if (state.wc.isDestroyed()) return
    try {
      state.wc.mainFrame.send(TRANSLATE_PROGRESS_CHANNEL, { error: reason })
    } catch {
      // The top frame went away; there is no overlay to tell.
    }
  }

  private publishProgress(state: TabState): void {
    if (state.wc.isDestroyed()) return
    const values = [...state.frames.values()]
    const aggregate: TranslateProgress = {
      done: values.reduce((sum, value) => sum + value.done, 0),
      total: values.reduce((sum, value) => sum + value.total, 0),
      failed: values.reduce((sum, value) => sum + value.failed, 0),
      running: state.state === 'working' && (values.length === 0 || values.some((value) => value.running))
    }
    try {
      state.wc.mainFrame.send(TRANSLATE_PROGRESS_CHANNEL, aggregate)
    } catch {
      // Nothing to draw on.
    }
  }
}

/** Every frame in a tab, including the top one, without duplicates. */
const framesOf = (wc: WebContents): Electron.WebFrameMain[] => {
  const frames: Electron.WebFrameMain[] = []
  const seen = new Set<number>()
  const add = (frame: Electron.WebFrameMain): void => {
    if (seen.has(frame.routingId)) return
    seen.add(frame.routingId)
    frames.push(frame)
  }
  add(wc.mainFrame)
  for (const frame of wc.mainFrame.framesInSubtree) add(frame)
  return frames
}

const parseProgress = (value: unknown): TranslateProgress | null => {
  if (value === null || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const number = (entry: unknown): number =>
    typeof entry === 'number' && Number.isFinite(entry) && entry >= 0 ? Math.floor(entry) : 0
  return {
    done: number(record.done),
    total: number(record.total),
    failed: number(record.failed),
    running: record.running === true
  }
}


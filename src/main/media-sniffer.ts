/**
 * What a page actually loaded, watched rather than guessed.
 *
 * A browser already sees every response a page makes, so this asks the one question that is cheap and
 * reliable: is the response a video or audio file, or a streaming manifest? It watches
 * `onResponseStarted` (the headers arrive, nothing is downloaded twice) and leaves the page's own
 * requests alone. Segments, byte-range chunks and tiny UI sounds are excluded because they are pieces of
 * a stream, not things a person wants to save.
 *
 * The list belongs to a tab and disappears when that tab loads another document: media from the page
 * before is media for the page before. Manifests are fetched again through the page's session so the page
 * receives them as it did - cookies and referer included - and parsed for renditions, length and DRM.
 */

import { randomUUID } from 'node:crypto'
import type { MediaItem, MediaKind } from '../shared/media'
import { parseM3u8, parseMpd, type ManifestInfo } from './media-manifest'

const HLS_TYPES = ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl']
const DASH_TYPES = ['application/dash+xml']
const FILE_EXTS = new Set([
  'mp4',
  'webm',
  'm4a',
  'm4v',
  'mp3',
  'flv',
  'mov',
  'ogg',
  'oga',
  'ogv',
  'wav',
  'flac',
  'mkv',
  'aac',
  'opus'
])
/** Pieces of a stream, never answered as the stream. */
const SEGMENT_EXTS = new Set(['ts', 'm4s', 'm4f', 'cmfv', 'cmfa', 'mp2t', 'key', 'vtt', 'webvtt'])
const SEGMENT_TYPES = ['video/mp2t', 'video/iso.segment', 'audio/iso.segment', 'text/vtt']
/** `range=` and friends mark a byte slice of a bigger file (MSE players' chunks). */
const RANGE_PARAMS = /[?&](range|bytestart|byteend|start_byte|end_byte)=/i
/** Smaller files are UI sounds, probes and previews. */
const MIN_FILE_BYTES = 200_000
const MAX_ITEMS_PER_TAB = 40

export interface SnifferContents {
  getURL(): string
  getTitle(): string
  on(event: string, listener: (...args: never[]) => void): void
  once(event: string, listener: (...args: never[]) => void): void
  session?: unknown
}

export interface ResponseStartedDetails {
  id: number
  url: string
  method: string
  webContentsId?: number
  statusCode: number
  referrer: string
  responseHeaders?: Record<string, string[]>
  resourceType?: string
}

export interface SnifferSession {
  webRequest: {
    onResponseStarted(listener: (details: ResponseStartedDetails) => void): void
  }
}

export interface SnifferHost {
  /** The tab a webContents belongs to, with the id the shell uses. */
  tab(webContentsId: number): { tabId: number; webContents: SnifferContents } | undefined
}

interface TabMedia {
  items: Map<string, MediaItem>
  /** Renditions of a master seen on the page: not listed as finds of their own. */
  children: Set<string>
  pageUrl: string
}

export interface MediaFinding {
  kind: MediaKind
  ext: string
  mime?: string
  size?: number
}

const extensionOf = (url: string): string => {
  try {
    return /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? ''
  } catch {
    return ''
  }
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

const pathOf = (url: string): string => {
  try {
    const parsed = new URL(url)
    return parsed.origin + parsed.pathname + parsed.search
  } catch {
    return url
  }
}

/** A media URL's extension from its MIME type when the path has none. */
const extensionFromMime = (mime: string): string => {
  const subtype = mime.split('/')[1] ?? ''
  if (subtype === 'mpeg') return mime.startsWith('audio') ? 'mp3' : 'mpg'
  if (subtype === 'quicktime') return 'mov'
  if (subtype === 'x-flv') return 'flv'
  if (subtype === 'x-matroska') return 'mkv'
  return /^[a-z0-9]{2,4}$/.test(subtype) ? subtype : 'mp4'
}

/**
 * What one response is, or null when it is not media a person would save.
 *
 * The rules are deliberately conservative in the direction that matters: a stream's `.ts`/`.m4s` segment,
 * a byte-range chunk and a sub-200 KB file are all things that would flood the list and never be the
 * thing the user wants. `size`, when known, is the whole length (Content-Range's total on a 206).
 */
export const classifyMedia = (
  url: string,
  contentType: string,
  size: number | undefined
): MediaFinding | null => {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  const ext = extensionOf(url)
  if (SEGMENT_EXTS.has(ext) || SEGMENT_TYPES.includes(mime)) return null
  let kind: MediaKind
  if (HLS_TYPES.includes(mime) || ext === 'm3u8') kind = 'hls'
  else if (DASH_TYPES.includes(mime) || ext === 'mpd') kind = 'dash'
  else if (/^(video|audio)\//.test(mime) || FILE_EXTS.has(ext)) kind = 'file'
  else return null
  if (kind === 'file') {
    // A media-looking URL that answered with text or JSON is an error page, not a video.
    if (/^(text|application\/json)/.test(mime)) return null
    if (RANGE_PARAMS.test(url)) return null
    // YouTube's player fetches googlevideo chunks; yt-dlp gets YouTube as a whole.
    if (/\.googlevideo\.com$/.test(hostOf(url))) return null
    if (size !== undefined && size < MIN_FILE_BYTES) return null
  }
  return {
    kind,
    ext: kind === 'hls' ? 'm3u8' : kind === 'dash' ? 'mpd' : ext || extensionFromMime(mime),
    ...(mime ? { mime } : {}),
    ...(size !== undefined ? { size } : {})
  }
}

/** What to call a find: the file's own name when it has a real one, else the page's title. */
const titleFor = (kind: MediaKind, url: string, contents: SnifferContents, pageUrl: string): string => {
  // A document still loading has the previous page's title; the new address is the honest fallback.
  const committed = contents.getURL() === pageUrl
  const page = (committed ? contents.getTitle().trim() : '') || hostOf(pageUrl) || 'video'
  if (kind !== 'file') return page
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
    const stem = name.replace(/\.[^.]+$/, '')
    const hashed = /^[0-9a-f-]{16,}$/i.test(stem) || (/^[\w-]{24,}$/.test(stem) && /\d/.test(stem))
    if (stem && !hashed && !/^(video|media|playback|index|master|file|download)$/i.test(stem)) return stem
  } catch {
    // The page's title is the fallback, below.
  }
  return page
}

export class MediaSniffer {
  private readonly tabs = new Map<number, TabMedia>()
  private readonly sessions = new WeakSet<object>()
  private readonly listeners = new Set<(tabId: number) => void>()
  /** The document a tab is loading. A response usually arrives before its page url is committed. */
  private readonly navigating = new Map<number, string>()

  /**
   * @param host maps the response's webContents to a tab.
   * @param fetchText fetches a manifest through the page's session (cookies, referer), or null.
   */
  constructor(
    private readonly host: SnifferHost,
    private readonly fetchText: (url: string, tabId: number, referer?: string) => Promise<string | null>
  ) {}

  install(session: SnifferSession): void {
    if (this.sessions.has(session)) return
    this.sessions.add(session)
    session.webRequest.onResponseStarted((details) => this.consider(details))
  }

  /** Watch a tab: its list clears when it loads another document. */
  watch(tabId: number, contents: SnifferContents): void {
    contents.on('did-start-navigation' as never, ((event: { isMainFrame: boolean; isSameDocument: boolean; url: string }) => {
      if (!event.isMainFrame || event.isSameDocument) return
      if (event.url !== '') this.navigating.set(tabId, event.url)
      this.clear(tabId)
    }) as never)
    contents.on('did-navigate-in-page' as never, ((...args: unknown[]) => {
      const [, url, isMainFrame] = args as [unknown, string, boolean]
      if (!isMainFrame) return
      const previous = this.tabs.get(tabId)?.pageUrl
      if (previous !== undefined && pathOf(previous) !== pathOf(url)) this.clear(tabId)
    }) as never)
    contents.once('destroyed' as never, (() => {
      this.tabs.delete(tabId)
      this.navigating.delete(tabId)
    }) as never)
  }

  onChange(listener: (tabId: number) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  list(tabId: number): MediaItem[] {
    const tab = this.tabs.get(tabId)
    if (tab === undefined) return []
    return [...tab.items.values()]
      .filter((item) => !tab.children.has(item.url))
      .reverse()
      .map((item) => ({ ...item }))
  }

  count(tabId: number): number {
    return this.list(tabId).length
  }

  get(tabId: number, itemId: string): MediaItem | undefined {
    const item = this.tabs.get(tabId)?.items.get(itemId)
    return item === undefined ? undefined : { ...item }
  }

  /** Add a URL a page's own `<video>`/`<audio>` element plays (the source may not have been requested). */
  addElementSource(tabId: number, contents: SnifferContents, url: string): void {
    if (this.findByUrl(tabId, url) !== undefined) return
    const ext = extensionOf(url)
    const kind: MediaKind = ext === 'm3u8' ? 'hls' : ext === 'mpd' ? 'dash' : 'file'
    this.add(tabId, contents, { kind, url, ext: ext || 'mp4', referer: contents.getURL() })
  }

  private clear(tabId: number): void {
    if (!this.tabs.has(tabId)) return
    this.tabs.delete(tabId)
    for (const listener of this.listeners) listener(tabId)
  }

  private emit(tabId: number): void {
    for (const listener of this.listeners) listener(tabId)
  }

  private consider(details: ResponseStartedDetails): void {
    if (details.webContentsId === undefined || details.method !== 'GET') return
    if (details.statusCode !== 200 && details.statusCode !== 206) return
    const header = (name: string): string =>
      Object.entries(details.responseHeaders ?? {}).find(([key]) => key.toLowerCase() === name)?.[1]?.[0] ?? ''
    const contentType = header('content-type')
    const total = /\/(\d+)\s*$/.exec(header('content-range'))?.[1]
    const size = Number(total ?? header('content-length')) || undefined
    const finding = classifyMedia(details.url, contentType, size)
    if (finding === null) return
    const tabId = this.host.tab(details.webContentsId)?.tabId
    if (tabId === undefined) return
    const contents = this.host.tab(details.webContentsId)?.webContents
    if (contents === undefined) return
    const existing = this.findByUrl(tabId, details.url)
    if (existing !== undefined) {
      if (finding.size !== undefined && existing.size === undefined) {
        existing.size = finding.size
        this.emit(tabId)
      }
      return
    }
    this.add(tabId, contents, {
      ...finding,
      url: details.url,
      ...(details.referrer ? { referer: details.referrer } : {})
    })
  }

  private findByUrl(tabId: number, url: string): MediaItem | undefined {
    const items = this.tabs.get(tabId)?.items
    if (items === undefined) return undefined
    for (const item of items.values()) if (item.url === url) return item
    return undefined
  }

  private add(
    tabId: number,
    contents: SnifferContents,
    finding: MediaFinding & { url: string; referer?: string }
  ): void {
    const pageUrl = this.navigating.get(tabId) ?? contents.getURL()
    let tab = this.tabs.get(tabId)
    if (tab === undefined) {
      tab = { items: new Map(), children: new Set(), pageUrl }
      this.tabs.set(tabId, tab)
    }
    tab.pageUrl = pageUrl
    const item: MediaItem = {
      id: randomUUID(),
      kind: finding.kind,
      url: finding.url,
      ext: finding.ext,
      ...(finding.mime ? { mime: finding.mime } : {}),
      ...(finding.size !== undefined ? { size: finding.size } : {}),
      title: titleFor(finding.kind, finding.url, contents, pageUrl),
      pageUrl,
      ...(finding.referer ? { referer: finding.referer } : {})
    }
    tab.items.set(item.id, item)
    if (tab.items.size > MAX_ITEMS_PER_TAB) {
      const oldest = tab.items.keys().next()
      if (!oldest.done) tab.items.delete(oldest.value)
    }
    this.emit(tabId)
    if (item.kind !== 'file') {
      void this.inspect(tabId, item).catch(() => undefined)
    }
  }

  /** Fetch a manifest the way the page did and record what it says. */
  private async inspect(tabId: number, item: MediaItem): Promise<void> {
    const text = await this.fetchText(item.url, tabId, item.referer)
    if (text === null) return
    let info: ManifestInfo
    if (item.kind === 'hls') {
      if (!text.trimStart().startsWith('#EXTM3U')) return
      info = parseM3u8(text, item.url)
      // A master's length and DRM are inside a rendition's playlist. The first child that answers is
      // used; a master may list alternate audio first, whose playlist has the same length.
      if (info.master) {
        for (const childUrl of info.children.slice(0, 3)) {
          const child = await this.fetchText(childUrl, tabId, item.referer)
          if (child === null) continue
          const media = parseM3u8(child, childUrl)
          if (info.duration === undefined && media.duration !== undefined) info.duration = media.duration
          if (info.drm === undefined && media.drm !== undefined) info.drm = media.drm
          info.live ||= media.live
          if (info.duration !== undefined && info.drm !== undefined) break
        }
      }
    } else {
      info = parseMpd(text)
    }
    const tab = this.tabs.get(tabId)
    if (tab === undefined || !tab.items.has(item.id)) return
    for (const child of info.children) tab.children.add(child)
    if (info.variants.length > 0) item.variants = info.variants
    if (info.duration !== undefined) item.duration = info.duration
    if (info.live) item.live = true
    if (info.drm !== undefined) item.drm = info.drm
    if (info.audioOnly) item.audioOnly = true
    const best = info.variants[0]?.bandwidth
    if (best !== undefined && info.duration !== undefined) {
      item.size = Math.round((best / 8) * info.duration)
      item.approx = true
    }
    this.emit(tabId)
  }
}

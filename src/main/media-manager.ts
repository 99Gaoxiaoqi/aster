/**
 * Video downloads, end to end: what each tab loaded, the quality the user picks, and the download row
 * that appears in Aster's Downloads list.
 *
 * Plain files go through Chromium's own download (it already handles redirects, cookies and progress).
 * HLS/DASH manifests and page URLs go through yt-dlp, with ffmpeg beside it, because a stream is not one
 * request. A yt-dlp run is an external program: it is authorized through the same permission card as
 * every other consequential action, and the two things it can be remembered for - running unsandboxed,
 * and writing outside Downloads - live in `MediaGrantStore`.
 *
 * A manifest is parsed when it is sniffed, so the quality list is in the UI before any download starts.
 * A page's yt-dlp analysis is different: it may take seconds, so it is bounded at ten seconds and its
 * absence degrades to the page's title and the default quality list rather than failing the tool call.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Cookie, Session, WebContents } from 'electron'
import type { ConfirmActionRequest, ConfirmActionResult } from '../shared/types'
import {
  QUALITY_CHOICE,
  formatSelector,
  type MediaChoiceId,
  type MediaItem,
  type MediaQuality,
  type MediaTabItem,
  type MediaToolsState
} from '../shared/media'
import type { DownloadState, DownloadStore } from './download-store'
import { reviewCommand, riskFolder, tildePath, type CommandReview } from './media-args'
import type { MediaGrantStore } from './media-grants'
import { MediaSniffer } from './media-sniffer'
import { MediaTools } from './media-tools'

/** How long a page's metadata query may take before the caller goes on without it. */
const PROBE_TIMEOUT_MS = 10_000
/** A page that never answers the no-tools check is "unknown", not "empty": continuing is the safe answer. */
const EMPTY_PAGE_CHECK_TIMEOUT_MS = 400
const NO_DOWNLOADABLE_MEDIA = 'This page has no downloadable media.'
const DIRECT_MEDIA_FILE = /\.(?:mp4|webm|m4v|m4a|mov|mp3|flv|ogg|oga|ogv|wav|flac|mkv|aac|opus)(?:$|[?#])/i
const DIRECT_MEDIA_MANIFEST = /\.(?:m3u8|mpd)(?:$|[?#])/i
const DOWNLOAD_TIMEOUT_MS = 6 * 60 * 60_000
const PROGRESS_MARK = 'ASTER-PROG '
const FILE_MARK = 'ASTER-FILE '
/** yt-dlp prints NA for a field it does not have; JSON will not take that as a value. */
const parseMarker = <T>(text: string): T | null => {
  try {
    return JSON.parse(text.replace(/(?<=[:[,])\s*NA(?=\s*[,}\])])/g, 'null')) as T
  } catch {
    return null
  }
}
const PARTS_FOLDER = '.aster-parts'

/** A page download either starts a row, or succeeds by saying there is nothing to start. */
export type PageDownloadOutcome =
  | { readonly kind: 'started'; readonly id: string }
  | { readonly kind: 'none'; readonly message: string }

export interface MediaManagerHost {
  downloads: DownloadStore
  downloadsFolder(): string
  tools: MediaTools
  grants: MediaGrantStore
  /** The shell's confirmation card. `media`) carries the command and why it needs a yes. */
  confirm(request: ConfirmActionRequest): Promise<ConfirmActionResult>
  /** Send these headers with Aster's next request for `url` in `session` (a download's Referer). */
  addRequestHeaders(session: Session, url: string, headers: Record<string, string>): void
  /** Start Chromium's own download and return the row id it will fill. */
  startFileDownload(session: Session, url: string): string
  /** Send a count change to the shell. */
  notify(event: { type: 'media'; tabId: number; count: number } | { type: 'media-tools'; state: MediaToolsState }): void
  /** Where Electron runs as Node for yt-dlp's JavaScript challenges. */
  execPath: string
}

interface WatchedTab {
  tabId: number
  webContents: WebContents
  title: string
}

interface MediaRun {
  cancel(): void
}

const safeName = (title: string): string => {
  const name = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const stem = [...name].slice(0, 120).join('').trim() || 'video'
  return stem
}

/** A title with the extension, unique enough for a download row; Chromium/yt-dlp add the suffix. */
const fileNameFor = (title: string, ext: string): string => `${safeName(title)}.${ext}`

/**
 * A Netscape cookies file for yt-dlp, from the session the page used.
 *
 * Only the cookies that apply to the URLs in the command are written, into a private temporary file
 * removed with the run. Without them a signed-in video downloads as a signed-out visitor.
 */
const writeCookies = async (
  session: Session,
  urls: readonly string[],
  file: string
): Promise<string | null> => {
  const lines = ['# Netscape HTTP Cookie File', '# Written by Aster for yt-dlp; deleted after use.']
  const seen = new Set<string>()
  for (const url of urls) {
    let cookies: Cookie[] = []
    try {
      cookies = await session.cookies.get({ url })
    } catch {
      continue
    }
    for (const cookie of cookies) {
      const key = `${cookie.domain}|${cookie.path}|${cookie.name}`
      if (seen.has(key) || /[\t\n\r]/.test(`${cookie.name}${cookie.value}`)) continue
      seen.add(key)
      const domain = cookie.domain ?? ''
      const dotted = !cookie.hostOnly && !domain.startsWith('.') ? `.${domain}` : domain
      lines.push(
        [
          `${cookie.httpOnly ? '#HttpOnly_' : ''}${dotted}`,
          cookie.hostOnly ? 'FALSE' : 'TRUE',
          cookie.path ?? '/',
          cookie.secure ? 'TRUE' : 'FALSE',
          String(Math.floor(cookie.expirationDate ?? 0)),
          cookie.name,
          cookie.value
        ].join('\t')
      )
    }
  }
  if (seen.size === 0) return null
  await writeFile(file, `${lines.join('\n')}\n`, { mode: 0o600 })
  return file
}

const killTree = (child: ChildProcess): void => {
  const pid = child.pid
  if (pid === undefined) {
    child.kill()
    return
  }
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      process.kill(-pid, 'SIGTERM')
    }
  } catch {
    try {
      child.kill()
    } catch {
      // Already gone.
    }
  }
}

interface YtFormat {
  format_id?: string
  ext?: string
  height?: number | null
  vcodec?: string | null
  acodec?: string | null
  tbr?: number | null
  filesize?: number | null
  filesize_approx?: number | null
  has_drm?: boolean | string
}

interface YtInfo {
  title?: string
  duration?: number
  is_live?: boolean
  live_status?: string
  formats?: YtFormat[]
  webpage_url?: string
}

export interface MediaProbe {
  title: string
  duration?: number
  live?: boolean
  drm?: boolean
  /** False when the query timed out or failed: the title and defaults came from the page. */
  analyzed: boolean
  choices: Array<{ id: MediaChoiceId; height?: number; ext: string; size?: number; approx?: boolean }>
}

const DEFAULT_CHOICES: MediaProbe['choices'] = [
  { id: 'best', ext: 'mp4' },
  { id: 'h1080', ext: 'mp4' },
  { id: 'h720', ext: 'mp4' },
  { id: 'h480', ext: 'mp4' },
  { id: 'audio', ext: 'm4a' }
]

/**
 * What a run that ended before finishing should leave on its row.
 *
 * Only one of these is the person's doing. Quitting the app stops every run too (`stopAll` marks them
 * all cancelled), and a row that then says "cancelled" would claim a click that never happened - so
 * the shutdown case keeps the state it always had. Kept as a function of one boolean so it can be
 * tested without a yt-dlp process: `spawn` is a direct import here, and driving a real child is a
 * different kind of test.
 */
export const endStateOf = (stopped: boolean): DownloadState => (stopped ? 'interrupted' : 'cancelled')

/**
 * The media of every regular tab, and the external programs that fetch the pieces a plain download
 * cannot.
 */
export class MediaManager {
  readonly sniffer: MediaSniffer
  private readonly tabs = new Map<number, WatchedTab>()
  private readonly runs = new Map<string, MediaRun>()
  /** Rows the user cancelled; their process's non-zero exit is not a failure to report. */
  private readonly cancelled = new Set<string>()
  private tools: MediaTools
  private stopped = false

  constructor(private readonly host: MediaManagerHost) {
    this.tools = host.tools
    this.sniffer = new MediaSniffer(
      {
        tab: (webContentsId) => {
          for (const [tabId, entry] of this.tabs) {
            if (entry.webContents.id === webContentsId) return { tabId, webContents: entry.webContents }
          }
          return undefined
        }
      },
      (url, tabId, referer) => this.fetchText(url, tabId, referer)
    )
    this.sniffer.onChange((tabId) => {
      host.notify({ type: 'media', tabId, count: this.sniffer.count(tabId) })
    })
    this.tools.onChanged((state) => host.notify({ type: 'media-tools', state }))
  }

  /** A session whose responses are watched. Private sessions are deliberately never passed here. */
  installSession(session: Session): void {
    this.sniffer.install({ webRequest: session.webRequest })
  }

  /** A tab was created: watch it, and forget it when it closes. */
  watchTab(tabId: number, webContents: WebContents, title: string): void {
    this.tabs.set(tabId, { tabId, webContents, title })
    this.sniffer.watch(tabId, webContents)
    webContents.once('destroyed', () => this.tabs.delete(tabId))
  }

  setTabTitle(tabId: number, title: string): void {
    const entry = this.tabs.get(tabId)
    if (entry !== undefined) entry.title = title
  }

  list(tabId: number): MediaItem[] {
    return this.sniffer.list(tabId)
  }

  count(tabId: number): number {
    return this.sniffer.count(tabId)
  }

  /** Every tab's finds, for the Downloads page, which is not the page that loaded them. */
  allItems(): MediaTabItem[] {
    return [...this.tabs.values()].flatMap((entry) =>
      this.sniffer.list(entry.tabId).map((item) => ({
        tabId: entry.tabId,
        tabTitle: entry.title,
        item
      }))
    )
  }

  toolsState(): MediaToolsState {
    return this.tools.state()
  }

  /** The active tab's page analysis, bounded at ten seconds and degraded rather than failed. */
  async probePage(tabId: number, url: string): Promise<MediaProbe> {
    const entry = this.tabs.get(tabId)
    const title = entry?.title ?? url
    try {
      await this.tools.ensure('core')
    } catch {
      return { title, analyzed: false, choices: DEFAULT_CHOICES }
    }
    const session = entry?.webContents.session
    if (session === undefined) return { title, analyzed: false, choices: DEFAULT_CHOICES }
    const info = await this.queryInfo(session, [url], PROBE_TIMEOUT_MS)
    if (info === null) return { title, analyzed: false, choices: DEFAULT_CHOICES }
    const formats = (info.formats ?? []).filter((format) => !format.has_drm)
    const videos = formats.filter(
      (format) => (!!format.vcodec && format.vcodec !== 'none') || (!format.vcodec && !!format.height)
    )
    const heights = [...new Set(videos.map((format) => format.height ?? 0).filter((height) => height > 0))].sort(
      (first, second) => second - first
    )
    const choices: MediaProbe['choices'] = [{ id: 'best', ext: 'mp4' }]
    for (const [limit, id] of [[1080, 'h1080'], [720, 'h720'], [480, 'h480']] as const) {
      const height = heights.find((candidate) => candidate <= limit)
      if (height !== undefined && !choices.some((choice) => choice.height === height)) {
        choices.push({ id, height, ext: 'mp4' })
      }
    }
    choices.push({ id: 'audio', ext: 'm4a' })
    return {
      title: info.title?.trim() || title,
      ...(info.duration !== undefined ? { duration: info.duration } : {}),
      ...(info.is_live === true || info.live_status === 'is_live' ? { live: true } : {}),
      drm: formats.length > 0 && formats.every((format) => format.has_drm === true),
      analyzed: true,
      choices
    }
  }

  /**
   * Download one sniffed item: a file through Chromium, a manifest through yt-dlp.
   *
   * DRM-protected streams are refused before anything starts; a live stream is allowed (it is copied as it
   * plays), because refusing it would hide a working feature behind a guess about intent.
   */
  async downloadItem(tabId: number, itemId: string, quality: MediaQuality = 'best'): Promise<string> {
    const item = this.sniffer.get(tabId, itemId)
    if (item === undefined) throw new Error('That media is no longer on the page. Reload it and try again.')
    if (item.drm !== undefined) throw new Error(`This video is protected by ${item.drm}, so it cannot be downloaded.`)
    const choice = QUALITY_CHOICE[quality] ?? 'best'
    if (item.kind === 'file') {
      const entry = this.tabs.get(tabId)
      if (entry === undefined) throw new Error('That tab has closed.')
      const referer = item.referer ?? item.pageUrl
      // Chromium drops a Referer passed to downloadURL; the request hook adds it back.
      if (referer !== '') this.host.addRequestHeaders(entry.webContents.session, item.url, { Referer: referer })
      return this.host.startFileDownload(entry.webContents.session, item.url)
    }
    return this.startStream(
      { source: item.url, title: item.title, pageUrl: item.pageUrl, ...(item.referer !== undefined ? { referer: item.referer } : {}) },
      tabId,
      choice
    )
  }

  /** Download a page through yt-dlp, at a quality the analysis offered (or the default). */
  async downloadPage(
    tabId: number,
    url: string,
    quality: MediaQuality = 'best'
  ): Promise<PageDownloadOutcome> {
    const entry = this.tabs.get(tabId)
    if (entry !== undefined) {
      const beforeTools = await this.inspectWithoutTools(entry, url)
      if (beforeTools === 'none') return { kind: 'none', message: NO_DOWNLOADABLE_MEDIA }
      if (beforeTools === 'file') {
        const pageUrl = entry.webContents.getURL()
        if (pageUrl !== '' && pageUrl !== url) {
          this.host.addRequestHeaders(entry.webContents.session, url, { Referer: pageUrl })
        }
        return { kind: 'started', id: this.host.startFileDownload(entry.webContents.session, url) }
      }
    }
    const probe = await this.probePage(tabId, url)
    if (probe.drm === true) throw new Error('This video is protected by DRM, so it cannot be downloaded.')
    // `analyzed:false` is "yt-dlp could not tell", not "empty". Only that plus no captured item is evidence.
    if (!probe.analyzed && this.sniffer.count(tabId) === 0) {
      return { kind: 'none', message: NO_DOWNLOADABLE_MEDIA }
    }
    const id = await this.startStream(
      { source: url, title: probe.title, pageUrl: url },
      tabId,
      QUALITY_CHOICE[quality] ?? 'best'
    )
    return { kind: 'started', id }
  }

  /**
   * Decide what can be known before touching `MediaTools`: that install is three serial downloads on first use.
   *
   * `none` is only returned from evidence that needs no external program: a loaded page with no media element,
   * or a direct link whose response says it is not there. Every uncertainty (`unknown`) keeps the old path, so
   * a video site this check cannot inspect is not refused.
   */
  private async inspectWithoutTools(
    entry: WatchedTab,
    url: string
  ): Promise<'none' | 'file' | 'unknown'> {
    const pageUrl = entry.webContents.getURL()
    const manifest = DIRECT_MEDIA_MANIFEST.test(url)
    const file = DIRECT_MEDIA_FILE.test(url)
    if ((manifest || file) && pageUrl !== '' && url !== pageUrl) {
      const answer = await this.directLinkAnswer(entry.webContents.session, url, pageUrl)
      if (answer === 'missing') return 'none'
      if (answer === 'media' && file) return 'file'
      return 'unknown'
    }
    if (this.sniffer.count(entry.tabId) > 0) return 'unknown'
    if (url !== '' && url !== pageUrl) {
      // A different page URL: only yt-dlp knows whether it holds a video, so do not call it empty.
      return 'unknown'
    }
    // `document.readyState` is the page's own statement; `isLoadingMainFrame()` can stay true for subresources
    // after the document is complete, which would turn an empty page into a tool-install wait by accident.
    return this.mediaElementAnswer(entry.webContents)
  }

  /** `missing` is a fact; a 403, 405, timeout or HTML response is not and must not become "no media". */
  private async directLinkAnswer(
    session: Session,
    url: string,
    referer: string
  ): Promise<'missing' | 'media' | 'unknown'> {
    try {
      const response = await session.fetch(url, {
        method: 'HEAD',
        credentials: 'include',
        ...(referer !== '' ? { headers: { Referer: referer } } : {}),
        signal: AbortSignal.timeout(750)
      })
      if (response.status === 404 || response.status === 410) return 'missing'
      if (!response.ok) return 'unknown'
      const type = (response.headers.get('content-type') ?? '').toLowerCase()
      if (/^(text\/|application\/json)/.test(type)) return 'unknown'
      const media =
        type === '' ||
        /^(video|audio)\//.test(type) ||
        type === 'application/octet-stream' ||
        type === 'binary/octet-stream' ||
        type === 'application/vnd.apple.mpegurl' ||
        type === 'application/dash+xml'
      return media ? 'media' : 'unknown'
    } catch {
      return 'unknown'
    }
  }

  /** A loaded page with no `<video>`/`<audio>` is the one empty case that needs no external program. */
  private async mediaElementAnswer(contents: WebContents): Promise<'none' | 'unknown'> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const verdict = await Promise.race([
        contents.executeJavaScript(`(() => {
          if (document.readyState === 'loading') return 'unknown'
          const media = document.querySelector('video, audio, source[src], object[type^="video/"], embed[type^="video/"]')
          if (media !== null) return 'unknown'
          if (document.querySelector('iframe, frame') !== null) return 'unknown'
          return 'none'
        })()`),
        new Promise<'unknown'>((resolve) => {
          timer = setTimeout(() => resolve('unknown'), EMPTY_PAGE_CHECK_TIMEOUT_MS)
        })
      ])
      return verdict === 'none' ? 'none' : 'unknown'
    } catch {
      return 'unknown'
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /**
   * The agent's `media` tool: yt-dlp/ffmpeg/ffprobe with the model's own arguments.
   *
   * The command is reviewed first (refusals are final), then authorized through the permission card,
   * then run in the Downloads folder with the tools' folder first on PATH. Output is capped so a runaway
   * command cannot fill memory through the agent bridge.
   */
  async runCommand(
    tabId: number | undefined,
    program: 'yt-dlp' | 'ffmpeg' | 'ffprobe',
    input: readonly string[],
    /** Set on the retry so a download that still wants a transcoder cannot loop. */
    retried = false
  ): Promise<{ code: number | null; stdout: string; stderr: string; command: string }> {
    const downloads = this.host.downloadsFolder()
    const args = input[0] === program ? input.slice(1) : [...input]
    const review = reviewCommand(program, args, downloads)
    if (review.refused !== undefined) throw new Error(review.refused)
    const command = [program, ...args].join(' ')
    const allowed = await this.authorize(tabId, program, command, review.risks)
    if (!allowed) throw new Error('The user declined; nothing ran.')
    await this.tools.ensure('core')
    const session = tabId === undefined ? null : this.tabs.get(tabId)?.webContents.session ?? null
    const urls = args.filter((argument) => /^https?:\/\//i.test(argument))
    let cookies: string | null = null
    if (program === 'yt-dlp' && session !== null && urls.length > 0) {
      await mkdir(join(downloads, PARTS_FOLDER), { recursive: true }).catch(() => undefined)
      cookies = await writeCookies(session, urls, join(downloads, PARTS_FOLDER, `cookies-${randomUUID()}.txt`))
    }
    const full =
      program === 'yt-dlp'
        ? [
            '--ignore-config',
            '--no-colors',
            '--newline',
            '--ffmpeg-location',
            this.tools.binDir,
            '--js-runtimes',
            `node:${this.host.execPath}`,
            '--user-agent',
            session?.getUserAgent() ?? 'Mozilla/5.0',
            ...(cookies !== null ? ['--cookies', cookies] : []),
            ...(args.includes('-P') || args.includes('--paths') ? [] : ['-P', `home:${downloads}`]),
            ...args
          ]
        : program === 'ffmpeg'
          ? ['-hide_banner', '-nostdin', ...args]
          : ['-hide_banner', ...args]
    const env = {
      ...process.env,
      PATH: `${this.tools.binDir}${process.platform === 'win32' ? ';' : ':'}${process.env['PATH'] ?? ''}`,
      ELECTRON_RUN_AS_NODE: '1',
      PYTHONIOENCODING: 'utf-8'
    }
    const child = spawn(this.tools.path(program), full, {
      cwd: downloads,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-200_000)
    })
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-200_000)
    })
    const code = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => killTree(child), DOWNLOAD_TIMEOUT_MS)
      child.once('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      child.once('close', (exit) => {
        clearTimeout(timer)
        resolve(exit)
      })
    })
    if (cookies !== null) await rm(cookies, { force: true }).catch(() => undefined)
    if (stderr.includes('ERROR:')) {
      const line = stderr
        .split('\n')
        .map((entry) => entry.trim())
        .filter((entry) => entry.startsWith('ERROR:'))
        .at(-1)
      if (line !== undefined) stderr = line.replace(/^ERROR:\s*/, '')
    }
    // A download that needs separate audio and video merged only discovers that halfway through, so this is
    // where the transcoder gets installed - not at launch. One retry, never a loop: a second failure means
    // something else is wrong and belongs in the error the caller already reports.
    const wantsTranscoder =
      program === 'yt-dlp' &&
      code !== 0 &&
      !retried &&
      !this.tools.ready &&
      /ffmpeg|ffprobe|merg/i.test(`${stdout}\n${stderr}`)
    if (wantsTranscoder) {
      await this.tools.ensure('transcode')
      return this.runCommand(tabId, program, input, true)
    }
    return { code, stdout, stderr, command }
  }

  /** Stop a media download the user cancelled in the Downloads list. */
  cancel(downloadId: string): boolean {
    const run = this.runs.get(downloadId)
    if (run === undefined) return false
    this.cancelled.add(downloadId)
    run.cancel()
    this.runs.delete(downloadId)
    return true
  }

  /** Quitting: every yt-dlp still running ends with what it started. */
  stopAll(): void {
    this.stopped = true
    for (const id of this.runs.keys()) this.cancelled.add(id)
    for (const run of this.runs.values()) run.cancel()
    this.runs.clear()
  }

  private async fetchText(url: string, tabId: number, referer?: string): Promise<string | null> {
    const session = this.tabs.get(tabId)?.webContents.session
    if (session === undefined) return null
    try {
      const response = await session.fetch(url, {
        ...(referer !== undefined ? { headers: { Referer: referer } } : {}),
        credentials: 'include'
      })
      if (!response.ok) return null
      const text = await response.text()
      return text.length > 4_000_000 ? null : text
    } catch {
      return null
    }
  }

  /** The permission card, skipped when a remembered grant covers every reason. */
  private async authorize(
    tabId: number | undefined,
    program: string,
    command: string,
    risks: CommandReview['risks']
  ): Promise<boolean> {
    const { grants } = this.host
    if (grants.covers(risks)) return true
    const rememberable =
      risks.length > 0 && risks.every((risk) => risk.kind === 'unsandboxed' || risk.folder !== undefined)
    const details = risks.map((risk) =>
      risk.kind === 'unsandboxed'
        ? `Runs without an OS sandbox: ${risk.detail}`
        : `Writes outside Downloads: ${tildePath(riskFolder(risk))}`
    )
    const result = await this.host.confirm({
      action: 'run',
      summary: `Run ${program}?`,
      ...(tabId !== undefined ? { tabId } : {}),
      details,
      media: { program, command, risks, rememberable }
    })
    if (result.allowed && result.remembered === true && rememberable) grants.remember(risks)
    return result.allowed
  }

  /** yt-dlp `-J`, killed at the deadline; null means "no answer", never a half-parsed one. */
  private async queryInfo(
    session: Session,
    urls: readonly string[],
    timeoutMs: number
  ): Promise<YtInfo | null> {
    const dir = join(this.host.downloadsFolder(), PARTS_FOLDER)
    await mkdir(dir, { recursive: true }).catch(() => undefined)
    const cookies = await writeCookies(session, urls, join(dir, `cookies-${randomUUID()}.txt`))
    const args = [
      '--ignore-config',
      '--no-colors',
      '--no-warnings',
      '--no-playlist',
      '--ffmpeg-location',
      this.tools.binDir,
      '--js-runtimes',
      `node:${this.host.execPath}`,
      '--user-agent',
      session.getUserAgent(),
      '--socket-timeout',
      '30',
      ...(cookies !== null ? ['--cookies', cookies] : []),
      '-J',
      '--',
      urls[0] as string
    ]
    const child = spawn(this.tools.path('yt-dlp'), args, {
      cwd: this.host.downloadsFolder(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PYTHONIOENCODING: 'utf-8' },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    const outcome = await new Promise<'ok' | 'timeout' | 'failed'>((resolve) => {
      const timer = setTimeout(() => {
        killTree(child)
        resolve('timeout')
      }, timeoutMs)
      child.once('error', () => {
        clearTimeout(timer)
        resolve('failed')
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        resolve(code === 0 ? 'ok' : 'failed')
      })
    })
    if (cookies !== null) await rm(cookies, { force: true }).catch(() => undefined)
    if (outcome !== 'ok') return null
    try {
      return JSON.parse(stdout) as YtInfo
    } catch {
      return null
    }
  }

  /** A yt-dlp download, as a row in the one Downloads list. */
  private async startStream(
    spec: { source: string; title: string; pageUrl: string; referer?: string },
    tabId: number,
    choice: MediaChoiceId
  ): Promise<string> {
    await this.tools.ensure('core')
    const entry = this.tabs.get(tabId)
    if (entry === undefined) throw new Error('That tab has closed.')
    const session = entry.webContents.session
    const downloads = this.host.downloads
    const dir = this.host.downloadsFolder()
    await mkdir(join(dir, PARTS_FOLDER), { recursive: true }).catch(() => undefined)
    const urls = [spec.source, spec.pageUrl]
    const cookies = await writeCookies(session, urls, join(dir, PARTS_FOLDER, `cookies-${randomUUID()}.txt`))
    const ext = choice === 'audio' ? 'm4a' : 'mp4'
    const base = fileNameFor(spec.title, ext)
    let filename = base
    for (let attempt = 1; existsSync(join(dir, filename)) && attempt <= 99; attempt++) {
      filename = `${base.slice(0, -(ext.length + 1))} (${attempt}).${ext}`
    }
    const stem = filename.slice(0, -(ext.length + 1))
    const risks = [
      { kind: 'unsandboxed' as const, detail: 'yt-dlp' },
      ...reviewCommand(
        'yt-dlp',
        ['-P', `home:${dir}`, ...(spec.referer !== undefined ? ['--referer', spec.referer] : [])],
        dir
      ).risks.slice(1)
    ]
    const allowed = await this.authorize(tabId, 'yt-dlp', `yt-dlp ${spec.source}`, risks)
    if (!allowed) throw new Error('The user declined; nothing was downloaded.')

    const id = `media-${randomUUID()}`
    downloads.upsert({
      id,
      filename,
      url: spec.pageUrl,
      receivedBytes: 0,
      totalBytes: 0,
      state: 'running',
      path: '',
      startedAt: Date.now()
    })

    const args = [
      '--ignore-config',
      '--no-colors',
      '--newline',
      '--no-playlist',
      '--no-mtime',
      '--no-simulate',
      '--ffmpeg-location',
      this.tools.binDir,
      '--js-runtimes',
      `node:${this.host.execPath}`,
      '--user-agent',
      session.getUserAgent(),
      '--socket-timeout',
      '30',
      '--retries',
      '5',
      '--fragment-retries',
      '10',
      ...(spec.referer !== undefined ? ['--referer', spec.referer] : []),
      '-f',
      formatSelector(choice),
      '-S',
      'res,vcodec:h264,acodec:aac',
      '--merge-output-format',
      'mp4',
      '-P',
      `home:${dir}`,
      '-P',
      `temp:${join(dir, PARTS_FOLDER)}`,
      '-o',
      `${stem.replace(/%/g, '%%')}.%(ext)s`,
      '--progress-template',
      `download:${PROGRESS_MARK}{"d":%(progress.downloaded_bytes)j,"t":%(progress.total_bytes)j,"e":%(progress.total_bytes_estimate)j,"f":%(info.format_id)j}`,
      '--print',
      `after_move:${FILE_MARK}%(filepath)j`,
      ...(cookies !== null ? ['--cookies', cookies] : []),
      ...(choice === 'audio' ? ['-x', '--audio-format', 'm4a'] : []),
      '--',
      spec.source
    ]
    const child = spawn(this.tools.path('yt-dlp'), args, {
      cwd: dir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PYTHONIOENCODING: 'utf-8' },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    this.runs.set(id, { cancel: () => killTree(child) })
    // The caller owns a download row, not the process: it returns as soon as yt-dlp is running, and
    // progress and the final state keep arriving through the row. Awaiting here would keep a button
    // disabled for the length of the video and block the agent's tool call behind it.
    // A failure is already written on the row; there is no caller left to reject.
    void this.watchStream(child, id, dir, filename, cookies).catch(() => undefined)
    return id
  }

  /** Progress, completion and failure of one yt-dlp run, written to its row. */
  private async watchStream(
    child: ChildProcess,
    id: string,
    dir: string,
    filename: string,
    cookies: string | null
  ): Promise<void> {
    const downloads = this.host.downloads
    if (child.stdout === null || child.stderr === null) {
      downloads.update(id, { state: 'failed' })
      return
    }
    let buffer = ''
    const parts = new Map<string, { received: number; total: number }>()
    let finalPath = ''
    let stderr = ''
    const publish = (received: number, total: number): void => {
      downloads.update(id, { receivedBytes: received, totalBytes: total })
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line.startsWith(PROGRESS_MARK)) {
          const progress = parseMarker<{
            d: number | null
            t: number | null
            e: number | null
            f: string | null
          }>(line.slice(PROGRESS_MARK.length))
          if (progress !== null) {
            parts.set(progress.f ?? '', {
              received: progress.d ?? 0,
              total: progress.t ?? progress.e ?? 0
            })
            const received = [...parts.values()].reduce((sum, part) => sum + part.received, 0)
            const total = [...parts.values()].reduce((sum, part) => sum + part.total, 0)
            publish(received, Math.max(total, received))
          }
        } else if (line.startsWith(FILE_MARK)) {
          finalPath = parseMarker<string>(line.slice(FILE_MARK.length)) ?? finalPath
        }
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-20_000)
    })
    const code = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => killTree(child), DOWNLOAD_TIMEOUT_MS)
      child.once('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      child.once('close', (exit) => {
        clearTimeout(timer)
        resolve(exit)
      })
    })
    this.runs.delete(id)
    if (cookies !== null) await rm(cookies, { force: true }).catch(() => undefined)
    // Two different ways a run can end without finishing, and the row has to say which: `stopAll` at
    // quit also puts every id in `cancelled`, so the set alone cannot tell them apart - `stopped` can.
    const asked = this.cancelled.delete(id)
    if (this.stopped || asked) {
      downloads.update(id, { state: endStateOf(this.stopped) })
      throw new Error('cancelled')
    }
    if (code !== 0) {
      const error = /ERROR:\s*(.+)/.exec(stderr)?.[1]?.trim() ?? `yt-dlp stopped (code ${String(code)}).`
      downloads.update(id, { state: 'failed' })
      throw new Error(error)
    }
    const path = finalPath || join(dir, filename)
    const size = await stat(path).then(
      (stats) => stats.size,
      () => 0
    )
    downloads.update(id, {
      state: 'done',
      path,
      filename: path.split(/[\\/]/).pop() ?? filename,
      receivedBytes: size,
      totalBytes: size
    })
  }
}
/**
 * yt-dlp and ffmpeg, fetched on first use and verified before they are ever executed.
 *
 * Distribution is pinned rather than "latest": the release tag, the asset for this platform, and its
 * SHA-256 are constants. A download is written to `<name>.download`, hashed while it streams, and only
 * renamed to the name the runner uses after the digest matches and the program answers `--version`.
 * A mismatch deletes the temporary file and refuses to install - a tampered or truncated binary is
 * never made runnable, however far the download got.
 *
 * ffmpeg-static publishes no checksum file, so its digests are pinned here from the b6.1.1 release;
 * yt-dlp's are from that release's published SHA2-256SUMS. Updating either is a code change with a new
 * pinned tag and digest, which is the point: an update cannot arrive unverified.
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { chmod, mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import type { MediaToolName, MediaToolsState } from '../shared/media'

const YT_DLP_TAG = '2026.11.23'
const FFMPEG_TAG = 'b6.1.1'
const YT_DLP_BASE = `https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_TAG}`
const FFMPEG_BASE = `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_TAG}`

/** No bytes for this long means the connection is stuck; retry. */
const STALL_MS = 30_000
const ATTEMPTS = 3

interface ToolSpec {
  file: string
  url: string
  sha256: string
  gzip: boolean
  versionArgs: string[]
}

interface PlatformAssets {
  ytDlp: { file: string; sha256: string }
  ffmpeg: string
  ffmpegSha256: string
  ffprobe: string
  ffprobeSha256: string
}

/** Pinned assets per platform. A platform missing here has no supported build. */
const ASSETS: Partial<Record<string, PlatformAssets>> = {
  'win32-x64': {
    ytDlp: { file: 'yt-dlp.exe', sha256: '622ed48023cac1daa52a3bf3a6ac38f03514de214b5f0fa069389fd0f6d17e5c' },
    ffmpeg: 'ffmpeg-win32-x64.gz',
    ffmpegSha256: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
    ffprobe: 'ffprobe-win32-x64.gz',
    ffprobeSha256: 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d'
  },
  'win32-arm64': {
    ytDlp: { file: 'yt-dlp_arm64.exe', sha256: '9bb324203d02970b70dab6c9f6a48bd5ff185db7859d562cdacd1dc655ccb72a' },
    ffmpeg: '',
    ffmpegSha256: '',
    ffprobe: '',
    ffprobeSha256: ''
  },
  'darwin-x64': {
    ytDlp: { file: 'yt-dlp_macos', sha256: '57654854886d0398a798895aadf5173e2749fbb5e249b9f3728022ab376e11fb' },
    ffmpeg: 'ffmpeg-darwin-x64.gz',
    ffmpegSha256: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
    ffprobe: 'ffprobe-darwin-x64.gz',
    ffprobeSha256: 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186'
  },
  'darwin-arm64': {
    ytDlp: { file: 'yt-dlp_macos', sha256: '57654854886d0398a798895aadf5173e2749fbb5e249b9f3728022ab376e11fb' },
    ffmpeg: 'ffmpeg-darwin-arm64.gz',
    ffmpegSha256: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
    ffprobe: 'ffprobe-darwin-arm64.gz',
    ffprobeSha256: 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be'
  },
  'linux-x64': {
    ytDlp: { file: 'yt-dlp_linux', sha256: '249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d' },
    ffmpeg: 'ffmpeg-linux-x64.gz',
    ffmpegSha256: 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa',
    ffprobe: 'ffprobe-linux-x64.gz',
    ffprobeSha256: '25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067'
  },
  'linux-arm64': {
    ytDlp: { file: 'yt-dlp_linux_aarch64', sha256: 'fb847a2e4a9ddc8cf5fcfb4bb7f42ba8969ecf72068def0278074f9d300bd13c' },
    ffmpeg: 'ffmpeg-linux-arm64.gz',
    ffmpegSha256: '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0',
    ffprobe: 'ffprobe-linux-arm64.gz',
    ffprobeSha256: '2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8'
  }
}

const TOOLS: readonly MediaToolName[] = ['yt-dlp', 'ffmpeg', 'ffprobe']

/** What a caller needs installed: everything, or just the downloader. */
export type MediaNeed = 'core' | 'transcode'

const specsFor = (platform: NodeJS.Platform, arch: string): Record<MediaToolName, ToolSpec> | null => {
  const assets = ASSETS[`${platform}-${arch}`]
  if (assets === undefined || assets.ffmpeg === '') return null
  const exe = platform === 'win32' ? '.exe' : ''
  return {
    'yt-dlp': {
      file: `yt-dlp${exe}`,
      url: `${YT_DLP_BASE}/${assets.ytDlp.file}`,
      sha256: assets.ytDlp.sha256,
      gzip: false,
      versionArgs: ['--version']
    },
    ffmpeg: {
      file: `ffmpeg${exe}`,
      url: `${FFMPEG_BASE}/${assets.ffmpeg}`,
      sha256: assets.ffmpegSha256,
      gzip: true,
      versionArgs: ['-version']
    },
    ffprobe: {
      file: `ffprobe${exe}`,
      url: `${FFMPEG_BASE}/${assets.ffprobe}`,
      sha256: assets.ffprobeSha256,
      gzip: true,
      versionArgs: ['-version']
    }
  }
}

/** What a download stream needs from `fetch`: a body, and an abort signal. */
export type ToolFetch = (
  url: string,
  init: { signal: AbortSignal }
) => Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null }>

export type VersionRunner = (file: string, args: string[]) => Promise<string>

export interface MediaToolsOptions {
  dir: string
  fetch?: ToolFetch
  runVersion?: VersionRunner
  platform?: NodeJS.Platform
  arch?: string
}

/** The digest of a downloaded asset, compared case-insensitively against the pinned value. */
export const digestMatches = (actual: string, expected: string): boolean =>
  actual.toLowerCase() === expected.toLowerCase()

class ToolIntegrityError extends Error {
  constructor(tool: MediaToolName, expected: string, actual: string) {
    super(
      `${tool} failed its release check: expected SHA-256 ${expected}, received ${actual}. The binary was not installed.`
    )
    this.name = 'ToolIntegrityError'
  }
}
/**
 * The three programs, in one folder, checked by running them.
 *
 * `ensure()` is shared: two calls made while the first download is running wait for the same install
 * rather than starting a second one. The state is small because the shell only needs progress and the
 * versions; failures carry the reason so a download can say why it did not start.
 */
export class MediaTools {
  private readonly dir: string
  private readonly fetchImpl: ToolFetch
  private readonly runVersion: VersionRunner
  private readonly specs: Record<MediaToolName, ToolSpec> | null
  private installing: MediaToolsState['installing'] = null
  private error: string | undefined
  private pending: Promise<void> | null = null
  private versions: Partial<Record<MediaToolName, string>> = {}
  private listener: ((state: MediaToolsState) => void) | null = null
  private lastProgressAt = 0

  constructor(options: MediaToolsOptions) {
    this.dir = options.dir
    this.fetchImpl = options.fetch ?? ((url, init) => globalThis.fetch(url, init))
    this.runVersion = options.runVersion ?? runVersionOf
    this.specs = specsFor(options.platform ?? process.platform, options.arch ?? process.arch)
  }

  path(tool: MediaToolName): string {
    return join(this.dir, this.specs?.[tool].file ?? tool)
  }

  /** The folder yt-dlp's `--ffmpeg-location` points at. */
  get binDir(): string {
    return this.dir
  }

  get ready(): boolean {
    return TOOLS.every((tool) => existsSync(this.path(tool)))
  }

  state(): MediaToolsState {
    return {
      ready: this.ready,
      installing: this.installing,
      ...(this.error !== undefined ? { error: this.error } : {}),
      versions: { ...this.versions }
    }
  }

  onChanged(listener: (state: MediaToolsState) => void): void {
    this.listener = listener
  }

  /**
   * Which tools a caller actually needs.
   *
   * `core` is yt-dlp: it fetches, lists formats and downloads an original stream. That is what the first
   * install has to be, because it is 23.6 MB instead of 82.7 MB - the difference between about ten seconds
   * and about thirty-four on a measured 2.4 MB/s link (#115).
   *
   * `transcode` adds ffmpeg and ffprobe, which only matter once a download has to merge separate audio and
   * video streams or when stream details have to be inspected. Paying for those on first launch was the
   * old behaviour; it made everyone wait for a capability most first downloads never use.
   */
  ensure(need: MediaNeed = 'transcode'): Promise<void> {
    const wanted = TOOLS.filter((tool) => need === 'transcode' || tool === 'yt-dlp')
    if (wanted.every((tool) => existsSync(this.path(tool)))) return Promise.resolve()
    // One install at a time; a second caller with a wider need waits for the same run and then asks again,
    // which is why the pending promise is not keyed by `need`: two installs writing the same directory
    // would race on the same temporary names.
    this.pending ??= this.install(need).finally(() => {
      this.pending = null
    })
    if (need === 'transcode') return this.pending
    return this.pending.then(() => {
      // The install that was already running may have been the narrower one; ask once more for ours.
      if (wanted.every((tool) => existsSync(this.path(tool)))) return undefined
      return this.ensure(need)
    })
  }

  private publish(): void {
    this.listener?.(this.state())
  }

  private progress(tool: MediaToolName, received: number, total: number): void {
    this.installing = { tool, received, total }
    const now = Date.now()
    if (now - this.lastProgressAt < 150 && received < total) return
    this.lastProgressAt = now
    this.publish()
  }

  private async install(need: MediaNeed): Promise<void> {
    const specs = this.specs
    if (specs === null) {
      this.error = 'Video downloads are not available on this system.'
      this.publish()
      throw new Error(this.error)
    }
    this.error = undefined
    try {
      await mkdir(this.dir, { recursive: true })
      const missing = TOOLS.filter(
        (tool) => (need === 'transcode' || tool === 'yt-dlp') && !existsSync(this.path(tool))
      )
      if (missing.length === 0) return
      // The three downloads are independent, so they run together: the wait is the slowest tool, not the sum.
      // A failure is recorded against the tool that produced it and the other two still land, which is what
      // makes a retry a retry of one tool - `ensure()` recomputes `missing` from the disk every time.
      const received = new Map<MediaToolName, number>()
      const reportBytes = (tool: MediaToolName, bytes: number): void => {
        received.set(tool, bytes)
        let total = 0
        for (const value of received.values()) total += value
        this.progress(tool, total, 0)
      }
      const results = await Promise.allSettled(
        missing.map((tool) =>
          this.fetchTool(tool, specs[tool], (bytes) => reportBytes(tool, bytes)).then((version) => {
            this.versions = { ...this.versions, [tool]: version }
            return tool
          })
        )
      )
      this.installing = null
      const failed = results.flatMap((result, index) =>
        result.status === 'rejected' ? [{ tool: missing[index], reason: result.reason }] : []
      )
      if (failed.length > 0) {
        const named = failed.map((entry) => entry.tool).join(', ')
        const first = failed[0]?.reason
        const reason = first instanceof Error ? first.message : String(first)
        this.error = `${named}: ${reason}`
        this.publish()
        throw new Error(this.error, { cause: first })
      }
      this.publish()
    } catch (error) {
      this.installing = null
      this.error = this.error ?? (error instanceof Error ? error.message : String(error))
      this.publish()
      throw new Error(this.error, { cause: error })
    }
  }

  /** Download, verify, run, and only then publish the tool under its final name. */
  private async fetchTool(
    tool: MediaToolName,
    spec: ToolSpec,
    onBytes: (received: number) => void
  ): Promise<string> {
    const target = this.path(tool)
    const temporary = `${target}.download`
    let lastError: unknown
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        await downloadVerified(this.fetchImpl, tool, spec, temporary, onBytes)
        if (!process.platform.startsWith('win')) await chmod(temporary, 0o755)
        // A binary that will not start is as unusable as a tampered one: it is not installed.
        const version = await this.runVersion(temporary, spec.versionArgs)
        await rename(temporary, target)
        return version
      } catch (error) {
        lastError = error
        await rm(temporary, { force: true }).catch(() => undefined)
        if (error instanceof ToolIntegrityError) break
        if (attempt < ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 1000 * 3 ** (attempt - 1)))
      }
    }
    throw new Error(`Could not install ${tool}: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
  }
}

/**
 * Stream an asset to `file`, hashing the compressed bytes as they arrive.
 *
 * The expected digest is over the published asset (the `.gz` for ffmpeg), so the hash is taken before
 * gunzipping. A stall aborts the request; a digest mismatch throws ToolIntegrityError and leaves no
 * runnable file.
 */
async function downloadVerified(
  fetchImpl: ToolFetch,
  tool: MediaToolName,
  spec: ToolSpec,
  file: string,
  onBytes: (received: number) => void
): Promise<void> {
  const controller = new AbortController()
  let timer = setTimeout(() => controller.abort(), STALL_MS)
  const poke = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), STALL_MS)
  }
  try {
    const response = await fetchImpl(spec.url, { signal: controller.signal })
    if (!response.ok || response.body === null) throw new Error(`HTTP ${response.status}`)
    const hash = createHash('sha256')
    let received = 0
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk)
        received += chunk.length
        poke()
        onBytes(received)
        callback(null, chunk)
      }
    })
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
    const out = createWriteStream(file, { mode: 0o755 })
    if (spec.gzip) await pipeline(body, counter, createGunzip(), out)
    else await pipeline(body, counter, out)
    const digest = hash.digest('hex')
    if (!digestMatches(digest, spec.sha256)) throw new ToolIntegrityError(tool, spec.sha256, digest)
    if ((await stat(file)).size === 0) throw new Error('the downloaded file is empty')
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The download stalled.', { cause: error })
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** Run `--version`: the first line's version, or an error if the file does not start. */
function runVersionOf(file: string, args: string[]): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  execFile(file, args, { timeout: 120_000, windowsHide: true }, (error, stdout) => {
    if (error) {
      reject(new Error(`The downloaded tool does not run: ${error.message}`))
      return
    }
    const line = stdout.split('\n')[0]?.trim() ?? ''
    resolve(/version (\S+)/.exec(line)?.[1] ?? line)
  })
  return promise
}

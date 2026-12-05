/**
 * Media sniffing and downloading, as every process reads it.
 *
 * The main process finds media, the shell offers it, and the agent asks for it. All three name the same
 * things - a kind, a quality, a reason a command needs a card - so those words live here rather than in
 * three near-copies that drift apart.
 */

export type MediaKind = 'file' | 'hls' | 'dash'

/** One rendition a master playlist (or DASH manifest) offers. */
export interface MediaVariant {
  width?: number
  height?: number
  bandwidth?: number
}

/**
 * One found resource, as the tab's list holds it.
 *
 * `size` is a fact when the response said so and an estimate when `approx` is true (a manifest's
 * duration times its best bandwidth). `drm` is the key system that protects it, or 'DRM'; such an item is
 * shown but never fetched.
 */
export interface MediaItem {
  id: string
  kind: MediaKind
  url: string
  /** The file extension it would be saved as, without the dot. */
  ext: string
  mime?: string
  size?: number
  approx?: boolean
  title: string
  pageUrl: string
  /** What the page itself sent; servers check it. */
  referer?: string
  /** Renditions, tallest first. Absent for a plain file. */
  variants?: MediaVariant[]
  /** Seconds, when a manifest said so. */
  duration?: number
  live?: boolean
  drm?: string
  audioOnly?: boolean
}

/** What the download entry offers. `h` ids mean "the tallest rendition up to that height". */
export type MediaQuality = 'best' | '1080' | '720' | '480' | 'audio'

export type MediaChoiceId = 'best' | 'h1080' | 'h720' | 'h480' | 'audio'

export const QUALITY_CHOICE: Readonly<Record<MediaQuality, MediaChoiceId>> = {
  best: 'best',
  '1080': 'h1080',
  '720': 'h720',
  '480': 'h480',
  audio: 'audio'
}

/** yt-dlp's format selector for a choice. The same expression is what its own ranking would pick. */
export const formatSelector = (choice: MediaChoiceId): string => {
  if (choice === 'audio') return 'ba/b'
  if (choice === 'h1080') return 'bv*[height<=1080]+ba/b[height<=1080]'
  if (choice === 'h720') return 'bv*[height<=720]+ba/b[height<=720]'
  if (choice === 'h480') return 'bv*[height<=480]+ba/b[height<=480]'
  return 'bv*+ba/b'
}

/**
 * The qualities worth offering for one find.
 *
 * A plain file has one answer. A stream offers the heights its own manifest declared (capped at the three
 * familiar stops) and always an audio-only extraction, which yt-dlp can do even for a video-only master.
 */
export const qualityChoices = (item: Pick<MediaItem, 'kind' | 'variants'>): MediaQuality[] => {
  if (item.kind === 'file') return ['best']
  const heights = (item.variants ?? [])
    .map((variant) => variant.height ?? 0)
    .filter((height) => height > 0)
  const out: MediaQuality[] = ['best']
  for (const [limit, quality] of [[1080, '1080'], [720, '720'], [480, '480']] as const) {
    if (heights.some((height) => height <= limit) && !out.includes(quality)) out.push(quality)
  }
  out.push('audio')
  return out
}

/**
 * Why running an external program needs the user's yes.
 *
 * Only two kinds can be remembered, and each for the stated reason: the program runs without the OS
 * sandbox (every platform this build supports), and the command would write outside the Downloads folder.
 * Options that start other programs or load code are refused outright instead of offered.
 */
export interface MediaRisk {
  kind: 'unsandboxed' | 'outside'
  /** The program name ('yt-dlp') or the path it would write. */
  detail: string
  /** For 'outside': the folder the write lands in. */
  folder?: string
}

/** The two grant lists the user has allowed for good. */
export interface MediaGrants {
  programs: readonly string[]
  folders: readonly string[]
}

export type MediaToolName = 'yt-dlp' | 'ffmpeg' | 'ffprobe'

export interface MediaToolsState {
  ready: boolean
  installing: { tool: MediaToolName; received: number; total: number } | null
  error?: string
  versions: Partial<Record<MediaToolName, string>>
}

/** What a media download is doing, for the page that offers it. */
export interface MediaDownloadResult {
  ok: boolean
  /** The downloads row's id, when a download started. */
  id?: string
  filename?: string
  /** Why it did not start, in words the page can show. */
  error?: string
}

/** A found item plus the tab it belongs to, for the downloads page's list. */
export interface MediaTabItem {
  tabId: number
  tabTitle: string
  item: MediaItem
}

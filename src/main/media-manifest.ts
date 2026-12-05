/**
 * HLS and DASH manifests, read for what a download entry needs: the renditions, the length, whether it
 * is live, and whether it is protected.
 *
 * Pure text in, plain data out. Nothing here fetches or writes, which is what lets the rules be tested
 * against the small, real-shaped manifests in `tests/media-manifest.test.ts` instead of against a network.
 */

import type { MediaVariant } from '../shared/media'

export interface ManifestInfo {
  /** True when the playlist is a master (several renditions) or the manifest has more than one. */
  master: boolean
  variants: MediaVariant[]
  /** Rendition playlists named by a master. They are not listed separately. */
  children: string[]
  duration?: number
  live: boolean
  drm?: string
  audioOnly: boolean
}

const KEY_SYSTEMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/streamingkeydelivery|fairplay|94ce86fb-07ff-4f43-adb8-93d2fa968ca2/i, 'FairPlay'],
  [/edef8ba9-79d6-4ace-a3c8-27dcd51d21ed|widevine/i, 'Widevine'],
  [/9a04f079-9840-4286-ab92-e65be0885f95|playready/i, 'PlayReady']
]

const keySystem = (text: string): string | undefined =>
  KEY_SYSTEMS.find(([pattern]) => pattern.test(text))?.[1]

/** `KEY=value,KEY="quoted, value"` to a record. HLS attribute lists never nest deeper than that. */
const attributes = (line: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(line)) !== null) {
    out[match[1] as string] = (match[2] as string).replace(/^"|"$/g, '')
  }
  return out
}

const resolveUrl = (uri: string, base: string): string => {
  try {
    return new URL(uri, base).href
  } catch {
    return uri
  }
}

/**
 * An HLS playlist.
 *
 * A master's entries are `EXT-X-STREAM-INF` (the rendition) followed by its playlist URI; alternate
 * audio and I-frame playlists are named by URI attributes and are children too. A media playlist's
 * length is the sum of its `EXTINF`s, and the absence of `ENDLIST` on a media playlist is what live
 * means.
 */
export const parseM3u8 = (text: string, url: string): ManifestInfo => {
  const lines = text.split(/\r?\n/).map((line) => line.trim())
  const variants: MediaVariant[] = []
  const children: string[] = []
  let drm: string | undefined
  let duration = 0
  let segments = 0
  let ended = false
  let vod = false
  let audioOnly = true
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] as string
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = attributes(line.slice(18))
      const [width, height] = (attrs['RESOLUTION'] ?? '').split('x').map(Number)
      const codecs = attrs['CODECS'] ?? ''
      // A rendition with no codecs is taken for video; audio-only masters name an audio codec.
      if (height || !codecs || /avc|hvc|hev|vp0?9|av01|dvh/i.test(codecs)) audioOnly = false
      const bandwidth = Number(attrs['AVERAGE-BANDWIDTH'] ?? attrs['BANDWIDTH']) || undefined
      variants.push({
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(bandwidth ? { bandwidth } : {})
      })
      const next = lines.slice(index + 1).find((candidate) => candidate !== '' && !candidate.startsWith('#'))
      if (next) children.push(resolveUrl(next, url))
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = attributes(line.slice(13))
      if (attrs['URI']) children.push(resolveUrl(attrs['URI'], url))
    } else if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
      const attrs = attributes(line.slice(26))
      if (attrs['URI']) children.push(resolveUrl(attrs['URI'], url))
    } else if (line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-SESSION-KEY:')) {
      const attrs = attributes(line.slice(line.indexOf(':') + 1))
      const method = (attrs['METHOD'] ?? '').toUpperCase()
      const system = keySystem(`${attrs['KEYFORMAT'] ?? ''} ${attrs['URI'] ?? ''}`)
      // Plain AES-128 is ordinary HLS encryption: yt-dlp and players handle it. SAMPLE-AES names a DRM.
      if (method.startsWith('SAMPLE-AES') || system) drm ??= system ?? 'SAMPLE-AES'
    } else if (line.startsWith('#EXTINF:')) {
      duration += Number.parseFloat(line.slice(8)) || 0
      segments++
    } else if (line === '#EXT-X-ENDLIST') {
      ended = true
    } else if (line === '#EXT-X-PLAYLIST-TYPE:VOD') {
      vod = true
    }
  }
  const master = variants.length > 0
  variants.sort(
    (first, second) =>
      (second.height ?? 0) - (first.height ?? 0) || (second.bandwidth ?? 0) - (first.bandwidth ?? 0)
  )
  return {
    master,
    variants,
    children,
    ...(segments > 0 ? { duration } : {}),
    live: !master && segments > 0 && !ended && !vod,
    ...(drm ? { drm } : {}),
    audioOnly: master && audioOnly
  }
}

/** `PT1H2M3.5S` to seconds. */
const isoDuration = (value: string | undefined): number | undefined => {
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(value ?? '')
  if (!match) return undefined
  const [, days, hours, minutes, seconds] = match
  return (
    Number(days ?? 0) * 86_400 +
    Number(hours ?? 0) * 3_600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0)
  )
}

/**
 * A DASH manifest.
 *
 * Every `<Representation>` with a height is a video rendition; any `<ContentProtection>` means the stream
 * needs a licence server. `type="dynamic"` is a live manifest.
 */
export const parseMpd = (text: string): ManifestInfo => {
  const variants: MediaVariant[] = []
  const seen = new Set<number>()
  let audioOnly = true
  for (const match of text.matchAll(/<Representation\b([^>]*)>/g)) {
    const attrs = match[1] as string
    const height = Number(/\bheight="(\d+)"/.exec(attrs)?.[1]) || undefined
    const width = Number(/\bwidth="(\d+)"/.exec(attrs)?.[1]) || undefined
    const bandwidth = Number(/\bbandwidth="(\d+)"/.exec(attrs)?.[1]) || undefined
    if (!height) continue
    audioOnly = false
    if (seen.has(height)) continue
    seen.add(height)
    variants.push({ ...(width ? { width } : {}), height, ...(bandwidth ? { bandwidth } : {}) })
  }
  if (audioOnly && /mimeType="video\//.test(text)) audioOnly = false
  variants.sort((first, second) => (second.height ?? 0) - (first.height ?? 0))
  const protection = /<(?:\w+:)?ContentProtection\b[^>]*>/i.exec(text)?.[0]
  const manifest = /<MPD\b([^>]*)>/.exec(text)?.[1] ?? ''
  const duration = isoDuration(/mediaPresentationDuration="([^"]+)"/.exec(manifest)?.[1])
  const drm = protection ? (keySystem(protection) ?? 'DRM') : undefined
  return {
    master: variants.length > 1,
    variants,
    children: [],
    ...(duration !== undefined ? { duration } : {}),
    live: /\btype="dynamic"/.test(manifest),
    ...(drm ? { drm } : {}),
    audioOnly
  }
}

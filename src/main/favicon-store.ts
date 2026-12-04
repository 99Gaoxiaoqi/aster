/**
 * Real site icons, cached on disk.
 *
 * A tab's `page-favicon-updated` event carries the *address* of an icon, not the icon: a data: URL for
 * the sites that inline one, an http(s) URL for the rest. Keeping the address in a tab record would
 * mean a request to the site every time the sidebar redrew, and a page left open on a slow origin would
 * show a blank square until it answered. So the bytes are fetched once, named by their own hash, and
 * served from a local scheme afterwards.
 *
 * Content addressing is what makes the cache honest:
 *
 *   - the same icon declared by ten origins is one file (`<sha256>.png`), not ten;
 *   - a page that changes its icon writes a new file rather than overwriting a name a renderer may be
 *     caching, so no client ever shows yesterday's icon behind a 200;
 *   - an evicted entry can be deleted without asking which origin still points at it - the index says.
 *
 * Every entry keeps the address it came from. A page whose declaration is unchanged is not fetched
 * again: that is the case that happens on every reload, and it is the only one worth counting.
 *
 * All filesystem work is synchronous on purpose. The index is a few kilobytes, the callers are event
 * handlers that already run between frames, and an atomic rename is easier to reason about than a
 * write queue whose failure modes have no reporting path.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The scheme the shell and the internal pages load an icon through. */
export const ICON_SCHEME = 'aster-favicon'
/** Its one host. Kept explicit so a future second kind of icon cannot shadow this one. */
export const ICON_HOST = 'icon'

/** An icon bigger than this is a picture or a bug, not an icon. */
export const MAX_ICON_BYTES = 512 * 1024
/** Origins remembered. Past it the least recently seen go. */
export const MAX_ORIGINS = 400
/** Bytes of icon files kept. Past it the least recently seen origins go until it fits. */
export const MAX_TOTAL_BYTES = 24 * 1024 * 1024
/** A source address longer than this is not a declaration we can act on, and is not stored. */
const MAX_SOURCE = 400

export type IconExtension = '.png' | '.ico' | '.svg' | '.webp' | '.gif' | '.jpg'

const MIME: Record<IconExtension, string> = {
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg'
}

const HASH = /^[a-f0-9]{64}$/
const FILE = /^([a-f0-9]{64})(\.(png|ico|svg|webp|gif|jpg))$/
const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i
const HTTP = /^https?:\/\//i

interface StoredIcon {
  hash: string
  extension: IconExtension
  /** Last time this origin declared it. The eviction order is this, ascending. */
  at: number
  /** Bytes, for the total-size limit. Repeated for a shared hash; counted once when the limit is checked. */
  size: number
  /** The address it came from, so an unchanged declaration costs no request. */
  source: string
}

interface IconIndex {
  version: 1
  icons: Record<string, StoredIcon>
}

export interface IconBytes {
  readonly bytes: Uint8Array
  /** Ignored: the format is sniffed from the bytes, because servers get this wrong. */
  readonly contentType?: string
}

export interface FaviconStoreOptions {
  /** Downloads one address. Injected so the store can be tested without a network. */
  readonly fetchIcon?: (url: string) => Promise<IconBytes | null>
  readonly now?: () => number
  readonly maxOrigins?: number
  readonly maxTotalBytes?: number
}

export const iconKey = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/**
 * What the bytes actually are, judged by their first few bytes.
 *
 * The Content-Type header is not consulted: favicon servers answer `image/png` for a `.ico` often
 * enough that trusting it puts the wrong extension in a filename and the wrong type in a response.
 * A format this build cannot name is refused, because a browser is asked to decode it afterwards.
 */
export const sniffIcon = (bytes: Uint8Array): { extension: IconExtension; mime: string } | null => {
  const startsWith = (signature: readonly number[]): boolean =>
    bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value)
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { extension: '.png', mime: MIME['.png'] }
  if (startsWith([0x00, 0x00, 0x01, 0x00])) return { extension: '.ico', mime: MIME['.ico'] }
  if (startsWith([0x47, 0x49, 0x46, 0x38])) return { extension: '.gif', mime: MIME['.gif'] }
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') {
    return { extension: '.webp', mime: MIME['.webp'] }
  }
  if (startsWith([0xff, 0xd8, 0xff])) return { extension: '.jpg', mime: MIME['.jpg'] }
  // SVG is text: whitespace, an optional prolog, then the root element. Read as UTF-8 rather than
  // compared byte by byte so a byte-order mark or a leading comment does not hide a real icon.
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart()
  if (head.startsWith('<') && /<svg[\s>]/i.test(head)) return { extension: '.svg', mime: MIME['.svg'] }
  return null
}

/** The origin an icon is remembered for, or null for a page that has no site (internal pages, files). */
export const originOf = (pageUrl: string): string | null => {
  try {
    const url = new URL(pageUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

/**
 * The address to fetch from a page's declaration list.
 *
 * A data: image is already the bytes, so it wins: no request for something the page just handed over.
 * Otherwise the first http(s) address. Anything else (`chrome://favicon`, a relative path that reached
 * us unparsed, a `javascript:` string) is skipped rather than guessed at.
 */
export const pickIcon = (urls: readonly string[]): string | null => {
  for (const url of urls) if (DATA_IMAGE.test(url) && url.length <= MAX_SOURCE) return url
  for (const url of urls) if (HTTP.test(url) && url.length <= MAX_SOURCE) return url
  return null
}

/** Bytes carried by a `data:` image, or null when it is not one this build can read. */
export const decodeDataIcon = (url: string): Uint8Array | null => {
  if (!DATA_IMAGE.test(url)) return null
  const comma = url.indexOf(',')
  if (comma < 0) return null
  const meta = url.slice(5, comma)
  const payload = url.slice(comma + 1)
  try {
    if (/;base64/i.test(meta)) return new Uint8Array(Buffer.from(payload, 'base64'))
    return new TextEncoder().encode(decodeURIComponent(payload))
  } catch {
    return null
  }
}

/** The local address an icon is served at. */
export const iconUrl = (hash: string, extension: IconExtension): string =>
  `${ICON_SCHEME}://${ICON_HOST}/${hash}${extension}`

export class FaviconStore {
  private index: IconIndex = { version: 1, icons: {} }
  /** Fetches in flight, keyed `origin|source`, so two tabs on one site do not download one icon twice. */
  private readonly pending = new Map<string, Promise<boolean>>()

  constructor(
    private readonly directory: string,
    private readonly options: FaviconStoreOptions = {}
  ) {
    mkdirSync(this.directory, { recursive: true })
    this.index = this.read()
  }

  /** Where this page's icon is served from, or null when no icon was ever recorded for its site. */
  urlFor(pageUrl: string): string | null {
    const origin = originOf(pageUrl)
    if (origin === null) return null
    const entry = this.index.icons[origin]
    if (entry === undefined) return null
    return iconUrl(entry.hash, entry.extension)
  }

  /** The file behind a request for `hash.ext`, or null when the name is not one this store wrote. */
  pathFor(name: string): string | null {
    if (FILE.exec(name) === null) return null
    const path = join(this.directory, name)
    return existsSync(path) ? path : null
  }

  /** The content type for a file name this store wrote. */
  mimeFor(name: string): string | null {
    const match = FILE.exec(name)
    return match === null ? null : (MIME[match[2] as IconExtension] ?? null)
  }

  /**
   * Record what a page declared. Returns true when the stored icon changed, which is the caller's cue
   * to tell the UI; a false answer covers "not an http(s) page", "no usable address", "same as before",
   * "could not be fetched" and "not an image". None of those is an error worth showing.
   */
  record(pageUrl: string, urls: readonly string[]): Promise<boolean> {
    const origin = originOf(pageUrl)
    if (origin === null) return Promise.resolve(false)
    const source = pickIcon(urls)
    if (source === null) return Promise.resolve(false)

    const current = this.index.icons[origin]
    if (current !== undefined && current.source === source) {
      if (this.pathFor(`${current.hash}${current.extension}`) !== null) return Promise.resolve(false)
      // The file went away under the index (a cleanup, a crash between writes): fetch it again rather
      // than serving an address that answers 404 for the rest of the session.
    }

    const key = `${origin}\u0000${source}`
    const existing = this.pending.get(key)
    if (existing !== undefined) return existing
    const work = this.download(origin, source).finally(() => this.pending.delete(key))
    this.pending.set(key, work)
    return work
  }

  /** Forget an origin. Used by the tests and by nothing else yet; kept because eviction is not deletion. */
  forget(pageUrl: string): boolean {
    const origin = originOf(pageUrl)
    if (origin === null || this.index.icons[origin] === undefined) return false
    delete this.index.icons[origin]
    this.evict()
    this.cleanOrphans()
    this.write()
    return true
  }

  /** The origins on record, newest first. For diagnostics and tests; not shown in the UI. */
  origins(): Array<{ origin: string; url: string }> {
    return Object.entries(this.index.icons)
      .sort((left, right) => right[1].at - left[1].at)
      .map(([origin, entry]) => ({ origin, url: iconUrl(entry.hash, entry.extension) }))
  }

  private async download(origin: string, source: string): Promise<boolean> {
    const fetched = DATA_IMAGE.test(source)
      ? { bytes: decodeDataIcon(source) }
      : await (this.options.fetchIcon?.(source) ?? Promise.resolve(null)).catch(() => null)
    const bytes = fetched?.bytes ?? null
    if (bytes === null || bytes.length === 0 || bytes.length > MAX_ICON_BYTES) return false
    const sniffed = sniffIcon(bytes)
    if (sniffed === null) return false

    const hash = iconKey(bytes)
    const name = `${hash}${sniffed.extension}`
    const path = join(this.directory, name)
    if (!existsSync(path)) {
      try {
        writeFileSync(path, bytes, { mode: 0o600 })
      } catch {
        return false
      }
    }

    const previous = this.index.icons[origin]
    this.index.icons[origin] = {
      hash,
      extension: sniffed.extension,
      at: this.options.now?.() ?? Date.now(),
      size: bytes.length,
      source
    }
    this.evict()
    this.cleanOrphans()
    this.write()
    return previous === undefined || previous.hash !== hash || previous.extension !== sniffed.extension
  }

  /**
   * Bring the index back inside its two limits.
   *
   * Oldest first, and a file goes only when no surviving origin names it: the same icon can be the last
   * thing two unrelated sites have, and deleting it because one of them fell out of the window would
   * blank the other.
   */
  private evict(): void {
    const entries = Object.entries(this.index.icons).sort((left, right) => left[1].at - right[1].at)
    const maxOrigins = this.options.maxOrigins ?? MAX_ORIGINS
    const maxBytes = this.options.maxTotalBytes ?? MAX_TOTAL_BYTES

    while (entries.length > maxOrigins) {
      const entry = entries.shift()
      if (entry === undefined) break
      delete this.index.icons[entry[0]]
    }

    const total = (): number => {
      const sizes = new Map<string, number>()
      for (const entry of Object.values(this.index.icons)) {
        sizes.set(`${entry.hash}${entry.extension}`, entry.size)
      }
      return [...sizes.values()].reduce((sum, value) => sum + value, 0)
    }
    while (entries.length > 0 && total() > maxBytes) {
      const entry = entries.shift()
      if (entry === undefined) break
      delete this.index.icons[entry[0]]
    }
  }

  /**
   * Delete the files no surviving origin names.
   *
   * Content addressing is what makes this a directory question rather than a bookkeeping one. It also
   * covers the file left behind when a site changes its icon - the old hash has no entry any more - and
   * a file whose index update a crash never reached.
   */
  private cleanOrphans(): void {
    const live = new Set(Object.values(this.index.icons).map((entry) => `${entry.hash}${entry.extension}`))
    let present: string[] = []
    try {
      present = readdirSync(this.directory).filter((name) => FILE.test(name))
    } catch {
      // A directory that cannot be read has nothing to remove.
      return
    }
    for (const name of present) {
      if (live.has(name)) continue
      try {
        unlinkSync(join(this.directory, name))
      } catch {
        // A file someone else already removed is not this pass's problem.
      }
    }
  }

  private read(): IconIndex {
    const file = this.indexFile()
    if (!existsSync(file)) return { version: 1, icons: {} }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
      if (parsed === null || typeof parsed !== 'object') return { version: 1, icons: {} }
      const record = parsed as Record<string, unknown>
      const source = record.icons
      if (source === null || typeof source !== 'object' || Array.isArray(source)) return { version: 1, icons: {} }
      const icons: Record<string, StoredIcon> = {}
      for (const [origin, raw] of Object.entries(source as Record<string, unknown>)) {
        if (raw === null || typeof raw !== 'object') continue
        const entry = raw as Record<string, unknown>
        const hash = typeof entry.hash === 'string' ? entry.hash : ''
        const extension = typeof entry.extension === 'string' ? entry.extension : ''
        if (!HASH.test(hash) || !(extension in MIME)) continue
        icons[origin] = {
          hash,
          extension: extension as IconExtension,
          at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0,
          size: typeof entry.size === 'number' && Number.isFinite(entry.size) ? entry.size : 0,
          source: typeof entry.source === 'string' ? entry.source.slice(0, MAX_SOURCE) : ''
        }
      }
      return { version: 1, icons }
    } catch {
      return { version: 1, icons: {} }
    }
  }

  private write(): void {
    const file = this.indexFile()
    const temporary = `${file}.${process.pid}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(this.index, null, 2)}\n`, { mode: 0o600 })
      renameSync(temporary, file)
    } catch {
      try {
        unlinkSync(temporary)
      } catch {
        // Nothing useful to do; the cache is an optimisation, not a source of truth.
      }
    }
  }

  private indexFile(): string {
    return join(this.directory, 'index.json')
  }
}

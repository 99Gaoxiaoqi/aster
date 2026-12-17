/**
 * fetch_page: read a public web page without opening a tab.
 *
 * Why it exists: reading is cheap and interaction is expensive. A tab costs a
 * renderer, a visible piece of the user's window, and the user's attention. Most
 * agent work only needs the text of a page.
 *
 * The whole risk of this feature is one line long: the agent supplies the URL, so
 * the URL can point anywhere - including at the machine Aster is running on, or at
 * whatever else the local network exposes. Every hop is therefore resolved and
 * checked before a connection is made, and the body is capped so a hostile or
 * merely enormous page cannot exhaust memory.
 *
 * Deliberately not one of the checks that can be added later: a redirect is a new
 * URL, so it goes back through the same gate. `fetch(..., { redirect: 'follow' })`
 * would sidestep every check after the first hop.
 */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { chromeUserAgent } from '../main/browser-identity.js'

export interface FetchPageResult {
  title: string
  finalUrl: string
  contentType: string
  /**
   * HTTP status of the response that produced `text` - after redirects, so it is the
   * status of the page that was actually read.
   *
   * It exists because `truncated` used to carry this too: a 404 was reported as
   * `truncated: true`, which reads as "the body was cut short" and says nothing about
   * the page being an error. A model handed an error page could not tell it apart from
   * a short article.
   */
  status: number
  text: string
  /** True only when the body was cut short (byte cap or `maxChars`). Never about status. */
  truncated: boolean
}

export class UnsafeUrlError extends Error {
  /** Written out rather than as a constructor parameter property so the file also runs under strip-only TS. */
  readonly host: string

  constructor(message: string, host: string) {
    super(message)
    this.name = 'UnsafeUrlError'
    this.host = host
  }
}

const MAX_REDIRECTS = 10
const TIMEOUT_MS = 20_000
const MAX_BYTES = 5 * 1024 * 1024
const DEFAULT_MAX_CHARS = 24_000
const platformToken = (platform: NodeJS.Platform, arch: string): string => {
  if (platform === 'win32') return arch === 'arm64' ? 'Windows NT 10.0; ARM64' : 'Windows NT 10.0; Win64; x64'
  if (platform === 'darwin') return 'Macintosh; Intel Mac OS X 10_15_7'
  return arch === 'arm64' ? 'X11; Linux aarch64' : 'X11; Linux x86_64'
}

/**
 * The Chrome-reduced UA used by the agent's own page fetch. The main process passes the same
 * `app.userAgentFallback` it uses for utility traffic; a direct invocation (tests) falls back to the
 * runtime's Chromium version and platform, so the header never carries `Aster/` or `Electron/`.
 */
export const pageFetchUserAgent = (
  raw: string | undefined = process.env['ASTER_BROWSER_UA'],
  chromeVersion: string = process.versions.chrome ?? '120.0.0.0',
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string => {
  const source =
    raw !== undefined && raw.trim() !== ''
      ? raw
      : `Mozilla/5.0 (${platformToken(platform, arch)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`
  return chromeUserAgent(source)
}

const USER_AGENT = pageFetchUserAgent()

/** 0.0.0.0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16, 172.16/12, 192.168/16, 192.0.0/24, 198.18/15 */
function isPrivateIPv4(address: string): boolean {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const a = parts[0] ?? -1
  const b = parts[1] ?? -1
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  return false
}

/** ::1, ::, fe80::/10, fc00::/7, and IPv4-mapped forms of any blocked v4 address. */
function isPrivateIPv6(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0] ?? ''
  if (normalized === '::1' || normalized === '::') return true
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true
  // ::ffff:127.0.0.1 and ::ffff:7f00:1 both reach loopback.
  const mapped = /^::ffff:(.+)$/.exec(normalized)
  if (mapped) {
    const rest = mapped[1] ?? ''
    if (isIP(rest) === 4) return isPrivateIPv4(rest)
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest)
    if (hex) {
      const high = parseInt(hex[1] ?? '0', 16)
      const low = parseInt(hex[2] ?? '0', 16)
      const v4 = `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
      return isPrivateIPv4(v4)
    }
  }
  return false
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return isPrivateIPv4(address)
  if (family === 6) return isPrivateIPv6(address)
  // Anything not recognisable as an address is not something to connect to.
  return true
}

/**
 * Reject anything that is not a plain public http(s) destination.
 *
 * The host is resolved first: `localhost`, `2130706433`, `0x7f.0.0.1` and
 * `[::ffff:127.0.0.1]` all name the loopback interface without saying so, and a
 * literal-only check would wave every one of them through.
 */
export async function assertPublicUrl(rawUrl: string | URL): Promise<URL> {
  let url: URL
  try {
    url = typeof rawUrl === 'string' ? new URL(rawUrl) : rawUrl
  } catch {
    throw new UnsafeUrlError('That is not a valid URL.', String(rawUrl))
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError(`Only http and https are allowed, not ${url.protocol}`, url.hostname)
  }
  if (url.username || url.password) {
    // Credentials in the URL would be sent as part of the request and land in logs.
    throw new UnsafeUrlError('URLs with embedded credentials are not allowed.', url.hostname)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host) throw new UnsafeUrlError('The URL has no host.', url.hostname)

  const literal = isIP(host)
  if (literal) {
    if (isBlockedAddress(host)) {
      throw new UnsafeUrlError(`Refusing to fetch a private or local address (${host}).`, host)
    }
    return url
  }

  let addresses: Array<{ address: string }>
  try {
    addresses = await lookup(host, { all: true, verbatim: true })
  } catch (error) {
    throw new UnsafeUrlError(
      `Could not resolve ${host}: ${error instanceof Error ? error.message : String(error)}`,
      host
    )
  }
  if (addresses.length === 0) throw new UnsafeUrlError(`${host} did not resolve to any address.`, host)
  for (const { address } of addresses) {
    if (isBlockedAddress(address)) {
      throw new UnsafeUrlError(`Refusing to fetch ${host}: it resolves to ${address}, which is private or local.`, host)
    }
  }
  return url
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  rsquo: "'",
  lsquo: "'",
  ldquo: '"',
  rdquo: '"'
}

function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return ENTITIES[body.toLowerCase()] ?? match
  })
}

/** Turn a document into the text a person would read, without the markup. */
export function htmlToText(html: string): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = titleMatch ? decodeEntities(titleMatch[1] ?? '').replace(/\s+/g, ' ').trim() : ''

  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|canvas)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ')
  return {
    title,
    text: decodeEntities(text)
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<{ buffer: Buffer; truncated: boolean }> {
  if (!response.body) return { buffer: Buffer.alloc(0), truncated: false }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  let truncated = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      chunks.push(Buffer.from(value.slice(0, Math.max(0, maxBytes - (total - value.byteLength)))))
      truncated = true
      await reader.cancel().catch(() => undefined)
      break
    }
    chunks.push(Buffer.from(value))
  }
  return { buffer: Buffer.concat(chunks), truncated }
}

/**
 * Fetch a public page and return readable text.
 *
 * No cookies and no credentials are attached, and the request does not share state
 * with the user's browser session: this is a one-shot read, not a quiet way into
 * wherever the user is signed in.
 */
export async function fetchPage(rawUrl: string, options: { maxChars?: number } = {}): Promise<FetchPageResult> {
  const maxChars = Math.max(500, Math.min(options.maxChars ?? DEFAULT_MAX_CHARS, 200_000))
  let current = await assertPublicUrl(rawUrl)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(current, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5'
        }
      })
    } catch (error) {
      clearTimeout(timer)
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(controller.signal.aborted ? `Timed out after ${TIMEOUT_MS / 1000}s reading ${current.href}` : `${current.href}: ${reason}`)
    }

    try {
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) {
          throw new Error(`${current.href} answered ${response.status} without a Location header.`)
        }
        // A redirect is a brand new destination: re-run the whole gate on it.
        current = await assertPublicUrl(new URL(location, current).href)
        continue
      }
      const contentType = response.headers.get('content-type') ?? ''
      const { buffer, truncated: bodyTruncated } = await readCapped(response, MAX_BYTES)
      const isText = /^text\/|json|xml|javascript/i.test(contentType) || contentType === ''
      if (!isText) {
        return {
          title: '',
          finalUrl: current.href,
          contentType,
          status: response.status,
          text: `(${contentType || 'binary'} content, ${buffer.byteLength} bytes, not shown)`,
          truncated: bodyTruncated
        }
      }
      const charset = /charset=([\w-]+)/i.exec(contentType)?.[1]
      const raw = new TextDecoder(charset && charset !== 'utf-8' ? charset : 'utf-8').decode(buffer)
      const looksHtml = /html|xml/i.test(contentType) || /^\s*<(!doctype|html)/i.test(raw)
      const { title, text } = looksHtml ? htmlToText(raw) : { title: '', text: raw.trim() }
      const clipped = text.length > maxChars
      return {
        title,
        finalUrl: current.href,
        contentType,
        status: response.status,
        text: clipped ? `${text.slice(0, maxChars)}\n\n[... truncated at ${maxChars} characters]` : text,
        truncated: clipped || bodyTruncated
      }
    } finally {
      clearTimeout(timer)
    }
  }
  throw new Error(`More than ${MAX_REDIRECTS} redirects starting from ${rawUrl}.`)
}

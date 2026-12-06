/**
 * The decisions in-page translation makes without a browser: which frames may be translated, which
 * site a page belongs to and what rule it carries, and how a block of formatting is carried through
 * a model request and back.
 *
 * The page's own DOM work lives in `src/preload/translate-page.ts`. Everything here is pure so it can
 * be tested without Electron: a marker that survives a round trip, a long paragraph split without
 * losing a link, and a site rule that cannot be both "always" and "never".
 */

/** How a translation is drawn: under the original, or in its place. */
export type TranslateDisplay = 'bilingual' | 'replace'

/** The site lists a page is checked against. */
export interface TranslateSiteRules {
  readonly always: readonly string[]
  readonly never: readonly string[]
}

export const TRANSLATE_DISPLAYS: readonly TranslateDisplay[] = ['bilingual', 'replace']

/** What one provider request may carry. Longer paragraphs are split at marker-balanced boundaries. */
export const MAX_INPAGE_BLOCK_CHARS = 12_000

/** At most this many blocks in one IPC round trip. */
export const MAX_INPAGE_BATCH = 8

/** The marker form: `⟦n⟧` an atom, `⟦aN⟧`/`⟦/aN⟧` a carried element. */
export const INPAGE_MARKER = /(⟦\/?a?\d+⟧)/

/** Main → every frame: translate this document. */
export const TRANSLATE_RUN_CHANNEL = 'aster:translate:run'
/** Main → every frame: put the original text back. */
export const TRANSLATE_STOP_CHANNEL = 'aster:translate:stop'
/** Main → top frame (and a frame's own fallback): how far the tab is. */
export const TRANSLATE_PROGRESS_CHANNEL = 'aster:translate:progress'
/** Frame → main: one batch of blocks, answered in order. */
export const TRANSLATE_BATCH_CHANNEL = 'aster:translate:batch'
/** Frame → main: this frame's progress, aggregated for the top frame's overlay. */
export const TRANSLATE_FRAME_PROGRESS_CHANNEL = 'aster:translate:frame-progress'
/** Frame → main: this document is ready and would like the run if the tab is already translating. */
export const TRANSLATE_HELLO_CHANNEL = 'aster:translate:hello'

/**
 * Only a web document is a page the translator may read.
 *
 * An internal page, an extension's document or a view-source view has no site to remember a rule for
 * and no text a model should be handed. `about:blank` is deliberately excluded: an empty frame is not
 * a page, and translating it would only make the progress count lie.
 */
export const isTranslatableFrame = (url: string): boolean => /^https?:\/\//i.test((url ?? '').trim())

/** A site as a rule names it: the registrable domain when one exists, else the host. */
export const siteKey = (urlOrHost: string): string => {
  const raw = (urlOrHost ?? '').trim()
  if (raw === '') return ''
  let host = raw
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) host = new URL(raw).hostname
  } catch {
    return ''
  }
  host = host.replace(/^\./, '').replace(/:\d+$/, '').toLowerCase()
  if (host === '' || !/^[a-z0-9.-]+$/.test(host)) return ''
  const domain = registrableDomain(host)
  return domain === null || domain === '' || domain === host ? host.replace(/^www\./, '') : domain
}

/**
 * `tldts` is the dependency the extension rules already carry; requiring it here would pull a parser
 * into the preload bundle for one call. The subset that matters for a rule is the two-label rule and
 * the country second-level domains this app's own sites use; anything else keeps the host, which is a
 * narrower site key, never a wider one.
 */
const TWO_LABEL = /^(co|com|net|org|gov|edu|ac|ne|or|go|gob|mil|int)\.[a-z]{2}$/
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
const registrableDomain = (host: string): string | null => {
  // An address is its own site: chopping it into the last two labels would turn 127.0.0.1 into 0.1.
  if (IPV4.test(host)) return host
  const labels = host.split('.')
  if (labels.length <= 2) return host
  const last = labels[labels.length - 1] ?? ''
  const second = labels[labels.length - 2] ?? ''
  if (last.length === 2 && TWO_LABEL.test(`${second}.${last}`)) {
    return labels.slice(-3).join('.')
  }
  return labels.slice(-2).join('.')
}

/** Normalise a stored list: lower-case site keys, de-duplicated, bounded. A bad entry is dropped. */
export const normalizeSites = (value: unknown, limit = 500): string[] => {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const site = siteKey(entry)
    if (site === '' || out.includes(site)) continue
    out.push(site)
    if (out.length >= limit) break
  }
  return out
}

/**
 * The rule a site carries, or null.
 *
 * A site on both lists is a file somebody edited by hand, or a stale rule after the other list was
 * updated. "Never" wins: translating a page the person has excluded sends its text to a provider,
 * which is not something a disagreement inside a settings file may decide.
 */
export const ruleForSite = (urlOrHost: string, rules: TranslateSiteRules): 'always' | 'never' | null => {
  const site = siteKey(urlOrHost)
  if (site === '') return null
  if (rules.never.some((entry) => entry === site)) return 'never'
  if (rules.always.some((entry) => entry === site)) return 'always'
  return null
}

/** The words alone, without markers: what language detection and the "is it worth sending" check read. */
export const wordsOfMarked = (source: string): string => source.replace(/⟦\/?a?\d+⟧/g, '').replace(/\s+/g, ' ').trim()

/**
 * Whether a block is worth a request.
 *
 * A menu item, a date or a one-word label is not: translating it costs a request and reads worse
 * than leaving it alone. Two letters is the floor because "OK" and "Hi" are still words.
 */
export const worthSending = (source: string): boolean => {
  const words = wordsOfMarked(source)
  if (words.length < 2) return false
  // A letter (any script) is what makes a block text rather than a price, a date or an arrow.
  return /\p{L}/u.test(words)
}

/** The carrying elements a sanitised block may still name. */
export interface MarkedCaps {
  readonly links: number
  readonly atoms: number
}

/**
 * A model answer reduced to markers that can safely be rebuilt.
 *
 * Models occasionally invent a marker, drop a close, or renumber a pair. Every marker this function
 * cannot verify is removed and its words are kept: a translation with a missing link is readable, a
 * translation with a link opened around the rest of the page is not.
 */
export const sanitizeMarked = (text: string, caps: MarkedCaps): string => {
  const stack: number[] = []
  let out = ''
  for (const part of text.split(INPAGE_MARKER)) {
    const match = /^⟦(\/?)(a?)(\d+)⟧$/.exec(part)
    if (match === null) {
      out += part
      continue
    }
    const closing = match[1] === '/'
    const carried = match[2] === 'a'
    const index = Number(match[3])
    if (!carried) {
      if (!closing && index >= 1 && index <= caps.atoms) out += part
      continue
    }
    if (!closing) {
      if (index < 1 || index > caps.links || stack.includes(index)) continue
      stack.push(index)
      out += part
    } else {
      if (stack[stack.length - 1] !== index) continue
      stack.pop()
      out += part
    }
  }
  for (let index = stack.length - 1; index >= 0; index -= 1) out += `⟦/a${stack[index]}⟧`
  return out
}

/**
 * A marked block cut into provider-sized pieces without corrupting its markers.
 *
 * A cut is only made where no carried element is open, so each piece is a balanced string. When the
 * text offers no such place (one enormous link), the cut waits until the element closes; a request
 * somewhat over the limit is better than a request whose markup is broken.
 */
export const splitMarked = (source: string, maxChars: number = MAX_INPAGE_BLOCK_CHARS): string[] => {
  if (source.length <= maxChars) return [source]
  const tokens = source.split(INPAGE_MARKER).filter((token) => token !== '')
  const parts: string[] = []
  let current: string[] = []
  let chars = 0
  let stack: number[] = []
  let cut = -1
  let cutChars = 0
  let cutStack: number[] = []

  const flush = (): void => {
    if (current.length === 0) return
    if (cut > 0) {
      parts.push(current.slice(0, cut).join(''))
      current = current.slice(cut)
      chars -= cutChars
      stack = cutStack
    } else {
      parts.push(current.join(''))
      current = []
      chars = 0
      stack = []
    }
    cut = -1
    cutChars = 0
    cutStack = []
  }

  for (const token of tokens) {
    const match = /^⟦(\/?)(a?)(\d+)⟧$/.exec(token)
    if (match !== null && match[2] === 'a') {
      if (match[1] === '/') {
        const index = Number(match[3])
        if (stack[stack.length - 1] === index) stack.pop()
      } else {
        stack.push(Number(match[3]))
      }
      current.push(token)
      continue
    }
    if (match !== null) {
      current.push(token)
      continue
    }
    // Text: remember a whitespace boundary whenever no element is open, so a later cut can land there.
    for (const character of token) {
      current.push(character)
      chars += 1
      if (character === ' ' || character === '\n' || character === '\t') {
        if (stack.length === 0) {
          // Before the whitespace: the next piece starts with it, so no piece begins mid-word.
          cut = current.length - 1
          cutChars = chars - 1
          cutStack = []
        }
      }
      if (chars >= maxChars && stack.length === 0 && cut > 0) flush()
    }
    if (chars >= maxChars * 2 && stack.length === 0 && cut <= 0) {
      // No whitespace at all (a CJK paragraph or one long token): cut between tokens, which is safe
      // exactly because nothing is open.
      flush()
    }
  }
  if (current.length > 0) parts.push(current.join(''))
  return parts.filter((part) => part !== '')
}

/** A stored or posted block, rebuilt field by field. Unknown display values fall back to bilingual. */
export const sanitizeTranslateSettings = (raw: unknown): {
  display: TranslateDisplay
  always: string[]
  never: string[]
} => {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const display = source.display === 'replace' ? 'replace' : 'bilingual'
  return {
    display,
    always: normalizeSites(source.always),
    never: normalizeSites(source.never)
  }
}

/**
 * Where the progress overlay sits, as one small state machine.
 *
 * The overlay is drawn by the top frame from counts the main process aggregates across frames. `done`
 * with failures still says how many failed, because a page that translated eleven of twelve blocks
 * and silently presented itself as finished is the failure this line exists to prevent.
 */
export interface TranslateProgress {
  readonly done: number
  readonly total: number
  readonly failed: number
  readonly running: boolean
}

export const progressText = (progress: TranslateProgress, language: 'zh-CN' | 'en'): string => {
  const { done, total, failed, running } = progress
  if (running || done < total) {
    return language === 'en' ? `Translating ${done}/${total || '…'}` : `正在翻译 ${done}/${total || '…'}`
  }
  if (failed > 0) {
    return language === 'en' ? `Translated ${done}, ${failed} failed` : `已翻译 ${done} 段，${failed} 段失败`
  }
  return language === 'en' ? `Translated ${done} block${done === 1 ? '' : 's'}` : `已翻译 ${done} 段`
}

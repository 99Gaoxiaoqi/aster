/**
 * The decisions in-page translation makes without a browser: how a block is serialised for the model,
 * how the answer is put back into the text nodes it came from, and how blocks travel in batches.
 *
 * The page script only walks the DOM and applies paths; everything that can be wrong about the
 * translation itself is here, where a test can reach it without an Electron window. Two failures are
 * worth naming because both look like success:
 *
 * - **Markers dropped.** Inline elements are sent as `⟦aN⟧`/`⟦/aN⟧` so a model cannot see HTML and
 *   cannot rewrite it. If an answer loses them, the text count no longer matches the text nodes. The
 *   block still gets translated, but the answer is consolidated into one node and reported incomplete;
 *   the alternative - guessing which words belong in which span - is how a link ends up saying the
 *   wrong thing.
 * - **A short answer.** A model returning fewer strings than blocks is a partial answer, not a failure
 *   for the whole batch. The missing blocks stay in the original language and are counted as failed.
 *
 * Cookie-marker character note: `⟦`/`⟧` are rare enough in prose that a page's own text almost never
 * contains them, and the prompt says to keep them verbatim.
 */
import { getDomain } from 'tldts'
import { detectLanguage, type TextLanguage, type TranslateInto } from './translate'

export interface TextItem {
  readonly kind: 'text'
  /** Path from the block's root element, by child index. */
  readonly path: readonly number[]
  readonly text: string
}

export interface OpenItem {
  readonly kind: 'open'
  readonly path: readonly number[]
  readonly tag: string
}

export interface CloseItem {
  readonly kind: 'close'
  readonly path: readonly number[]
  readonly tag: string
}

export interface AtomItem {
  readonly kind: 'atom'
  readonly path: readonly number[]
  readonly tag: string
}

export type BlockItem = TextItem | OpenItem | CloseItem | AtomItem

/** One paragraph-ish run of inline content, as the page script serialised it. */
export interface RawBlock {
  /** Absolute path from the document to the block's root. */
  readonly root: readonly number[]
  readonly items: readonly BlockItem[]
}

export interface BlockSource {
  readonly source: string
  readonly textCount: number
}

export interface TextReplacement {
  readonly path: readonly number[]
  readonly text: string
}

export interface WritebackPlan {
  readonly replacements: readonly TextReplacement[]
  /** False when the answer's markers did not line up with the text nodes. */
  readonly complete: boolean
}

export interface BatchableBlock {
  readonly id: string
  readonly source: string
}

const MARKER = /⟦[^⟧]*⟧/gu

/** The text of a block, with inline structure encoded as markers the model is told to keep. */
export const buildBlockSource = (items: readonly BlockItem[]): BlockSource => {
  let source = ''
  let textCount = 0
  let nextMarker = 0
  const open: number[] = []
  let atoms = 0
  for (const item of items) {
    if (item.kind === 'text') {
      source += item.text
      textCount += 1
    } else if (item.kind === 'open') {
      const marker = nextMarker
      nextMarker += 1
      open.push(marker)
      source += `⟦a${marker}⟧`
    } else if (item.kind === 'close') {
      const marker = open.pop() ?? nextMarker++
      source += `⟦/a${marker}⟧`
    } else {
      source += `⟦n${atoms}⟧`
      atoms += 1
    }
  }
  return { source, textCount }
}

/** The answer with every marker removed; only used where the structure could not be kept. */
export const stripMarkers = (text: string): string => text.replace(MARKER, '').trim()

const textItemsOf = (items: readonly BlockItem[]): TextItem[] =>
  items.filter((item): item is TextItem => item.kind === 'text')

/**
 * Put a answer back into the block's own text nodes.
 *
 * `null` means there was nothing to write (an empty answer, or a block with only atoms). A plan whose
 * `complete` is false still carries replacements - the translation is not thrown away - but the caller
 * should count the block as degraded.
 */
export const writebackPlan = (items: readonly BlockItem[], translated: string): WritebackPlan | null => {
  const textItems = textItemsOf(items)
  if (textItems.length === 0) return null
  const answer = translated.trim()
  if (answer === '') return null

  const chunks = answer.split(MARKER).filter((chunk) => chunk !== '')
  if (chunks.length === textItems.length) {
    return {
      replacements: textItems.map((item, index) => ({ path: item.path, text: chunks[index] ?? '' })),
      complete: true
    }
  }

  // Models often drop the whitespace-only text node between two inline elements. Those nodes carry no
  // words, so keeping them as they are and aligning the answer with the remaining nodes is exact.
  const content = textItems
    .map((item, index) => (item.text.trim() === '' ? -1 : index))
    .filter((index) => index >= 0)
  if (chunks.length === content.length) {
    const byIndex = new Map<number, string>()
    content.forEach((index, slot) => byIndex.set(index, chunks[slot] ?? ''))
    return {
      replacements: textItems
        .map((item, index) => {
          const text = byIndex.get(index)
          return text === undefined ? null : { path: item.path, text }
        })
        .filter((entry): entry is TextReplacement => entry !== null),
      complete: true
    }
  }

  // The structure is gone. Keep the whole translation in the first text node that carried words and
  // blank the others, rather than leaving half the block in the original language.
  const first = content[0] ?? textItems.findIndex((item) => item.text.trim() !== '')
  const targetIndex = first < 0 ? 0 : first
  return {
    replacements: textItems.map((item, index) => ({
      path: item.path,
      text: index === targetIndex ? stripMarkers(answer) : item.text.trim() === '' ? item.text : ''
    })),
    complete: false
  }
}

/** Blocks in request-sized groups. A single oversized block is its own batch rather than dropped. */
export const batchBlocks = (
  blocks: readonly BatchableBlock[],
  maxChars = 3000,
  maxItems = 8
): BatchableBlock[][] => {
  const charLimit = Math.max(1, maxChars)
  const itemLimit = Math.max(1, maxItems)
  const batches: BatchableBlock[][] = []
  let current: BatchableBlock[] = []
  let chars = 0
  for (const block of blocks) {
    if (current.length === 0) {
      current = [block]
      chars = block.source.length
      continue
    }
    if (chars + block.source.length > charLimit || current.length >= itemLimit) {
      batches.push(current)
      current = [block]
      chars = block.source.length
    } else {
      current.push(block)
      chars += block.source.length
    }
  }
  if (current.length > 0) batches.push(current)
  return batches
}

/** The instruction for a batch. Numbered, fenced by JSON's own brackets, and explicit about markers. */
export const pageTranslatePrompt = (texts: readonly string[], into: TranslateInto): string => {
  const blocks = texts
    .map((text, index) => `[${index + 1}]\n${text}`)
    .join('\n\n')
  return [
    `把下面 ${texts.length} 段网页文字翻译成${into}。`,
    '这些是网页正文，可能来自不同的段落；逐段翻译，不要合并、不要省略、不要解释。',
    '保留原文中的 ⟦…⟧ 标记（例如 ⟦a0⟧、⟦/a0⟧、⟦n0⟧）及其顺序，它们代表链接、加粗等格式和内嵌内容，不要翻译或删除它们。',
    `只返回一个 JSON 数组，包含 ${texts.length} 个字符串，顺序与输入一致。不要代码块以外的说明。`,
    '',
    blocks
  ].join('\n')
}

export interface BatchAnswer {
  readonly texts: Array<string | null>
  /** False when nothing parseable came back at all. */
  readonly ok: boolean
}

const asTranslation = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed === '' ? null : trimmed
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    for (const key of ['text', 'translation', 'translated']) {
      if (typeof record[key] === 'string' && (record[key] as string).trim() !== '') {
        return (record[key] as string).trim()
      }
    }
  }
  return null
}

const arrayOf = (value: unknown): unknown[] | null => {
  if (Array.isArray(value)) return value
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    for (const key of ['translations', 'texts', 'items', 'blocks']) {
      if (Array.isArray(record[key])) return record[key] as unknown[]
    }
  }
  return null
}

/**
 * Read a batch answer, tolerantly but without inventing translations.
 *
 * A fenced array, a bare array, or an object wrapping one are accepted; a missing or non-string entry
 * is `null` (that block stays original), never an empty string substituted in its place.
 */
export const parseBatchAnswer = (answer: string, count: number): BatchAnswer => {
  const empty = (): BatchAnswer => ({ texts: Array.from({ length: count }, () => null), ok: false })
  if (count <= 0) return { texts: [], ok: false }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(answer)
  const text = (fenced?.[1] ?? answer).trim()
  if (text === '') return empty()

  const candidates = [text]
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1))
  const objectStart = text.indexOf('{')
  const objectEnd = text.lastIndexOf('}')
  if (objectStart >= 0 && objectEnd > objectStart) candidates.push(text.slice(objectStart, objectEnd + 1))

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      const array = arrayOf(parsed)
      if (array === null) continue
      const texts = array.slice(0, count).map(asTranslation)
      while (texts.length < count) texts.push(null)
      return { texts, ok: texts.some((entry) => entry !== null) }
    } catch {
      // Try the next candidate: a model's prose around a JSON array is common.
    }
  }

  // One block and no JSON: the whole answer is the translation. With many blocks there is no honest
  // way to tell which words belong to which block, so it stays a failed batch.
  if (count === 1) {
    const one = stripMarkers(text.replace(/^```[a-z]*\s*/i, '').replace(/```$/, ''))
    if (one !== '') return { texts: [one], ok: true }
  }
  return empty()
}

/** The site a URL belongs to, without the leading `www.` and without a port. */
export const siteOfUrl = (url: string): string | null => {
  try {
    const host = new URL(url).hostname.trim().toLowerCase()
    if (host === '') return null
    const domain = getDomain(host, { allowPrivateDomains: true })
    return (domain ?? host).replace(/^www\./, '')
  } catch {
    return null
  }
}

/** A stored site entry as a host: lower case, no scheme, no path, no port. */
export const normalizeSiteEntry = (value: string): string => {
  const trimmed = value.trim().toLowerCase()
  if (trimmed === '') return ''
  try {
    const withScheme = /^[a-z]+:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`
    return siteOfUrl(withScheme) ?? ''
  } catch {
    return ''
  }
}

/** A site or a subdomain of it (`news.example.com` matches `example.com`). */
export const siteMatches = (site: string, entries: readonly string[]): boolean =>
  entries.some((entry) => site === entry || site.endsWith(`.${entry}`))

export const normalizeSiteList = (values: readonly string[], limit = 500): string[] => {
  const out: string[] = []
  for (const value of values) {
    const site = normalizeSiteEntry(value)
    if (site === '' || out.includes(site)) continue
    if (out.length >= limit) break
    out.push(site)
  }
  return out
}

/** The language a document declares (`<html lang>`), reduced to the scripts this app knows. */
export const declaredLanguage = (tag: string): TextLanguage => {
  const first = tag.trim().toLowerCase().split(/[-_]/)[0] ?? ''
  if (first === 'zh') return 'zh'
  if (first === 'ja') return 'ja'
  if (first === 'ko') return 'ko'
  if (first === 'en') return 'en'
  return 'other'
}

/**
 * The page's language from its own sample first, its declaration second.
 *
 * The sample wins because a declaration lies (a site ships `lang="en"` over a Chinese body more often
 * than the reverse), while the declaration is the only answer for a page with almost no text.
 */
export const detectDocumentLanguage = (sample: string, declared: string): TextLanguage => {
  const detected = detectLanguage(sample)
  return detected === 'other' ? declaredLanguage(declared) : detected
}

export const languageIsTarget = (language: TextLanguage, into: TranslateInto): boolean =>
  into === '中文' ? language === 'zh' : language === 'en'

/**
 * Matching a request URL against one rule, in time linear in the URL's length.
 *
 * Extensions bring tens of thousands of rules (an ad blocker brings more), and every request of every
 * tab is matched on the main process's thread. A matcher whose cost can grow faster than the URL is a
 * browser that hangs, not a slow rule: a browser that ignored this hung at launch with Adblock Plus for
 * exactly this reason.
 *
 *   - `urlFilter` (`||ads.example^`, `|https://`, `*banner*`) is a pattern language of its own, not a
 *     regular expression. It is matched directly, part by part, each at the first place it fits - no
 *     backtracking, and the cost is bounded by the URL's length times the pattern's.
 *   - `regexFilter` is RE2's syntax in Chrome, and RE2 runs in linear time. RE2JS is used here, with
 *     RE2's syntax and its refusals (backreferences, lookarounds): a rule RE2 refuses is rejected, as
 *     Chromium rejects it.
 *
 * V8's own RegExp is deliberately not used: its backtracking engine turns `(a+)+$` into a hang, and an
 * extension is exactly the party that would ship that pattern.
 */
import { RE2JS } from 're2js'

/** A separator for `^`: anything but a letter, a digit or one of `_-.%`. */
const isSeparator = (character: string): boolean => !/[a-zA-Z0-9_\-.%]/.test(character)

type Anchor = 'none' | 'start' | 'domain'

/** One `urlFilter`, ready to match: its parts between `*`, its anchors, its case. */
export class UrlPattern {
  private readonly parts: string[]
  private readonly left: Anchor
  private readonly right: boolean
  private readonly caseSensitive: boolean

  constructor(filter: string, caseSensitive = false) {
    let source = filter
    let left: Anchor = 'none'
    if (source.startsWith('||')) {
      left = 'domain'
      source = source.slice(2)
    } else if (source.startsWith('|')) {
      left = 'start'
      source = source.slice(1)
    }
    this.right = source.endsWith('|')
    if (this.right) source = source.slice(0, -1)
    this.caseSensitive = caseSensitive
    this.parts = (caseSensitive ? source : source.toLowerCase()).split('*')
    this.left = left
  }

  test(rawUrl: string): boolean {
    const url = this.caseSensitive ? rawUrl : rawUrl.toLowerCase()
    const [first, ...rest] = this.parts as [string, ...string[]]
    if (this.left === 'none') {
      if (rest.length === 0 && this.right) return this.endsAt(url, first, 0)
      const at = this.find(url, first, 0)
      return at !== null && this.restFrom(url, rest, at)
    }
    // Anchored: the first part only where the anchor allows - the URL's start, or the start of one of
    // its host's labels (`||example.com` also matches `www.example.com`).
    for (const start of this.left === 'start' ? [0] : labelStarts(url)) {
      const end = this.at(url, first, start)
      if (end !== null && this.restFrom(url, rest, end)) return true
    }
    return false
  }

  /** The parts after the first, each at the first place it fits; the last at the end if anchored. */
  private restFrom(url: string, rest: string[], from: number): boolean {
    let position = from
    for (let index = 0; index < rest.length; index++) {
      const part = rest[index] ?? ''
      const last = index === rest.length - 1
      if (last && this.right) return this.endsAt(url, part, position)
      const end = this.find(url, part, position)
      if (end === null) return false
      position = end
    }
    // No `*` after the first part: an anchored right end means it ended at the URL's end.
    if (rest.length === 0 && this.right) return position === url.length
    return true
  }

  /** Where `part` ends when it matches at `start`, or null. `^` may match the URL's end. */
  private at(url: string, part: string, start: number): number | null {
    let position = start
    for (const character of part) {
      if (character === '^') {
        if (position === url.length) continue // the end of the url is a separator, once
        if (!isSeparator(url[position] ?? '')) return null
        position++
      } else {
        if (url[position] !== character) return null
        position++
      }
    }
    return position
  }

  /** Where `part` ends at its first place from `from`, or null. */
  private find(url: string, part: string, from: number): number | null {
    if (part === '') return from
    for (let start = from; start <= url.length; start++) {
      const end = this.at(url, part, start)
      if (end !== null) return end
    }
    return null
  }

  /** Whether `part` fits somewhere from `from` and ends at the URL's end. */
  private endsAt(url: string, part: string, from: number): boolean {
    // `^` at the end may match the end itself: try both lengths it can take there.
    for (let start = Math.max(from, url.length - part.length); start <= url.length; start++) {
      if (this.at(url, part, start) === url.length) return true
    }
    return false
  }
}

/**
 * Whether `text` is all of `glob`, `*` standing for anything (a match pattern's path, as Chrome's):
 * its parts in order, each at the first place it fits, the last at the end.
 */
export const globMatches = (glob: string, text: string): boolean => {
  const parts = glob.split('*')
  const first = parts[0] ?? ''
  if (!text.startsWith(first)) return false
  if (parts.length === 1) return text === first
  const last = parts[parts.length - 1] ?? ''
  if (text.length < first.length + last.length || !text.endsWith(last)) return false
  let position = first.length
  const end = text.length - last.length
  for (const part of parts.slice(1, -1)) {
    const at = text.indexOf(part, position)
    if (at < 0 || at + part.length > end) return false
    position = at + part.length
  }
  return true
}

/** Where a `||` pattern may start: the host's first character and the start of each of its labels. */
const labelStarts = (url: string): number[] => {
  const scheme = url.indexOf('://')
  if (scheme < 0) return []
  const hostStart = scheme + 3
  let hostEnd = url.length
  for (const character of '/?#') {
    const at = url.indexOf(character, hostStart)
    if (at >= 0 && at < hostEnd) hostEnd = at
  }
  const out = [hostStart]
  for (let index = hostStart; index < hostEnd; index++) {
    if (url[index] === '.') out.push(index + 1)
  }
  return out
}

/** A compiled `regexFilter`: a test, and its groups (a redirect's `regexSubstitution`). */
export interface LinearRegex {
  test: (url: string) => boolean
  exec: (url: string) => Array<string | undefined> | null
}

/**
 * A `regexFilter` on RE2 (linear time), case-insensitive unless the rule says; null when RE2 refuses
 * it (Chrome rejects those rules too) or it is longer than Chrome's 2000-character limit.
 */
export const linearRegExp = (source: string, caseSensitive = false): LinearRegex | null => {
  if (source.length > 2000) return null
  let compiled: RE2JS
  try {
    compiled = RE2JS.compile(source, caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE)
  } catch {
    return null
  }
  return {
    test: (url) => compiled.matcher(url).find(),
    exec: (url) => {
      const matcher = compiled.matcher(url)
      if (!matcher.find()) return null
      const groups: Array<string | undefined> = []
      for (let index = 0; index <= matcher.groupCount(); index++) {
        groups.push(matcher.group(index) ?? undefined)
      }
      return groups
    }
  }
}

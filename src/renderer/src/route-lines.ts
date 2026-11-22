/**
 * Route-table text, parsed and formatted.
 *
 * Kept out of the component so the syntax can be tested without React, and out of the main process
 * because a bad line should be refused before it crosses the bridge: a rule that is silently dropped
 * looks exactly like a rule that never matched, and the person who typed it deserves to be told which.
 */

export type RouteRule = {
  readonly pattern: string
  readonly kind: 'external' | 'rewrite'
  readonly target?: string
}

/**
 * Why a line was refused, as a code plus the pieces that make the sentence.
 *
 * It used to be a finished Chinese sentence, which meant this module decided what language the user
 * reads. A code can be translated, and it can also be asserted on: a test that matches /缺少 "->"/
 * passes on any sentence containing those characters, while a test on 'missingArrow' fails the moment
 * the meaning changes.
 */
export type RouteLineError =
  | { code: 'missingArrow'; line: string }
  | { code: 'emptyPattern' }
  | { code: 'emptyRewriteTarget' }
  | { code: 'unknownTarget'; received: string }

export interface ParsedRouteLine {
  rule?: RouteRule
  error?: RouteLineError
}

/** `^https?://ads\.example\.com/ -> external` or `^https://old/ -> rewrite:https://new/$1` */
export const parseRouteLine = (
  line: string
): {
  rule?: { readonly pattern: string; readonly kind: 'external' | 'rewrite'; readonly target?: string }
  error?: RouteLineError
} => {
  const trimmed = line.trim()
  if (trimmed === '' || trimmed.startsWith('#')) return {}

  const arrow = trimmed.indexOf('->')
  if (arrow < 0) return { error: { code: 'missingArrow', line: trimmed } }

  const pattern = trimmed.slice(0, arrow).trim()
  const right = trimmed.slice(arrow + 2).trim()
  if (pattern === '') return { error: { code: 'emptyPattern' } }

  if (right === 'external') return { rule: { pattern, kind: 'external' } }

  if (right.startsWith('rewrite:')) {
    const target = right.slice('rewrite:'.length).trim()
    if (target === '') return { error: { code: 'emptyRewriteTarget' } }
    return { rule: { pattern, kind: 'rewrite', target } }
  }

  return { error: { code: 'unknownTarget', received: right } }
}

export const formatRouteLine = (rule: RouteRule): string =>
  rule.kind === 'external' ? `${rule.pattern} -> external` : `${rule.pattern} -> rewrite:${rule.target ?? ''}`

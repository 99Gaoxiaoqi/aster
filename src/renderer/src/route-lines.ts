/**
 * Route-table text, parsed and formatted.
 *
 * Kept out of the component so the syntax can be tested without React, and out of the main process
 * because a bad line should be refused before it crosses the bridge: a rule that is silently dropped
 * looks exactly like a rule that never matched, and the person who typed it deserves to be told which.
 */

export type RouteRule = { pattern: string; kind: 'external' | 'rewrite'; target?: string }

export interface ParsedRouteLine {
  rule?: RouteRule
  error?: string
}

/** `^https?://ads\.example\.com/ -> external` or `^https://old/ -> rewrite:https://new/$1` */
export const parseRouteLine = (
  line: string
): { rule?: { pattern: string; kind: 'external' | 'rewrite'; target?: string }; error?: string } => {
  const trimmed = line.trim()
  if (trimmed === '' || trimmed.startsWith('#')) return {}

  const arrow = trimmed.indexOf('->')
  if (arrow < 0) return { error: `缺少 "->"：${trimmed}` }

  const pattern = trimmed.slice(0, arrow).trim()
  const right = trimmed.slice(arrow + 2).trim()
  if (pattern === '') return { error: '左边（匹配规则）不能为空' }

  if (right === 'external') return { rule: { pattern, kind: 'external' } }

  if (right.startsWith('rewrite:')) {
    const target = right.slice('rewrite:'.length).trim()
    if (target === '') return { error: 'rewrite 后面要跟目标地址' }
    return { rule: { pattern, kind: 'rewrite', target } }
  }

  return { error: `右边只能是 external 或 rewrite:<目标>，收到 "${right}"` }
}

export const formatRouteLine = (rule: RouteRule): string =>
  rule.kind === 'external' ? `${rule.pattern} -> external` : `${rule.pattern} -> rewrite:${rule.target ?? ''}`

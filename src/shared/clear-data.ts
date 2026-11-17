/**
 * Clearing what a browser accumulates.
 *
 * The interesting part is not the deleting; it is the promise. "Clear my data" is the one button where
 * a browser can lose something the person did not know it had, so three rules govern this file:
 *
 *   Every kind is separate and named. There is no "clear everything" checkbox: cookies are what keeps
 *   you signed in, history is what the address bar suggests from, and the cache is only speed. A single
 *   checkbox would make the hardest-to-replace of the three the price of getting rid of the cheapest.
 *
 *   The counts are read before the button, not after. What is shown is what exists right now (entries,
 *   files, bytes), so "0 条" means there was nothing to lose and not "we cleared nothing".
 *
 *   Nothing is deleted that was not in the selection. The selection is sanitized here, and the caller
 *   acts on the sanitized value, so a checkbox that arrives misspelled cannot quietly become "all".
 */

export type ClearKind = 'history' | 'activity' | 'cookies' | 'cache'

export const CLEAR_KINDS: readonly ClearKind[] = ['history', 'activity', 'cookies', 'cache']

export interface ClearLabels {
  readonly title: string
  /** What is lost, in the person's terms rather than the API's. */
  readonly cost: string
}

export const CLEAR_COPY: Record<ClearKind, ClearLabels> = {
  history: { title: '浏览历史', cost: '地址栏就不会再提示你以前去过哪儿' },
  activity: { title: '活动记录', cost: 'agent 做过什么、下载过什么的那份记录会没' },
  cookies: { title: 'Cookie 与站点数据', cost: '所有网站都会退出登录' },
  cache: { title: '缓存文件', cost: '网页会稍微慢一次，别的没有影响' }
}

/** A count per kind, as the settings page shows it. */
export type ClearCounts = Record<ClearKind, number>

/**
 * The selection, without anything unrecognised.
 *
 * Duplicates collapse, order is the canonical one, and an unknown word is reported rather than
 * dropped silently: a request to clear `cookie` that results in clearing nothing looks exactly like a
 * browser that had nothing to clear.
 */
export const sanitizeSelection = (input: unknown): { kinds: ClearKind[]; unknown: string[] } => {
  const kinds: ClearKind[] = []
  const unknown: string[] = []
  if (!Array.isArray(input)) return { kinds, unknown }

  for (const entry of input) {
    if (typeof entry !== 'string') {
      unknown.push(String(entry))
      continue
    }
    if (!(CLEAR_KINDS as readonly string[]).includes(entry)) {
      unknown.push(entry)
      continue
    }
    const kind = entry as ClearKind
    if (!kinds.includes(kind)) kinds.push(kind)
  }

  // Canonical order, so the confirmation text does not depend on click order.
  return { kinds: CLEAR_KINDS.filter((kind) => kinds.includes(kind)), unknown: [...new Set(unknown)] }
}

/** The sentence shown before anything is deleted, including "nothing is selected". */
export const summarize = (kinds: readonly ClearKind[], counts: ClearCounts): string => {
  if (kinds.length === 0) return '什么都没选。'
  const lines = kinds.map((kind) => {
    const count = counts[kind] ?? 0
    const unit = kind === 'cache' ? 'MB' : '条'
    return `${CLEAR_COPY[kind].title}：${count} ${unit}`
  })
  return lines.join('；')
}

/** Bytes to a whole number of megabytes, so a cache reading is one number and not `12345678`. */
export const megabytes = (bytes: number): number => {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.max(1, Math.round(bytes / (1024 * 1024)))
}

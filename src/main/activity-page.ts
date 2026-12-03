/**
 * The activity page: what the browser did, in the order it did it.
 *
 * A page rather than a panel, for the same reason history and downloads are pages: a DOM overlay over
 * the page's rectangle is painted under the native view and cannot be seen at all.
 *
 * Only three fields are shown - when, what, and how it ended - because an activity list is scanned
 * rather than read. The detail line exists for the one sentence that makes an entry unambiguous, and
 * it is cut to a single line by the store rather than by css, so the file stays scannable on its own.
 *
 * `escape` and `style` are injected: `index.ts` owns the only html escaper and the only copy of the
 * palette, and a second copy of either is how the two drift apart silently.
 */
import type { ActivityEntry } from './activity-log'
import { ACTIVITY_KINDS, normaliseFilter } from './activity-filter'

export type Escape = (value: string) => string

export interface ActivityPageOptions {
  entries: readonly ActivityEntry[]
  /** Whatever the page should say about the last action, already plain text. */
  notice: string
  escape: Escape
  /** The shared `:root { ... }` block, injected by the caller. */
  style: string
  /** Rendered client-side as a date; the page itself is static html. */
  now?: number
  /** The filter the url asked for. Anything unrecognised is "all", never an empty list. */
  filter?: { kind: string; query: string }
  /** How many entries exist. Comes from the same read as `entries`, never from a second one. */
  total?: number
  /** How many of them the page was given to show. */
  window?: number
  /** True after a first press on "clear": the header now asks for the second one. */
  showClearConfirm?: boolean
}

const kindLabel = (kind: ActivityEntry['kind']): string => {
  if (kind === 'tool') return '工具'
  if (kind === 'navigate') return '导航'
  if (kind === 'permission') return '权限'
  return '下载'
}

/** Seconds-granularity time, local, without a locale dependency: `HH:MM`. */
export const clockOf = (at: number): string => {
  const date = new Date(at)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

/** `今天 / 昨天 / 10月16日`, so a long list does not repeat one date on every row. */
export const dayOf = (at: number, now: number): string => {
  const date = new Date(at)
  const today = new Date(now)
  const sameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

  if (sameDay(date, today)) return '今天'
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000)
  if (sameDay(date, yesterday)) return '昨天'
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

const row = (entry: ActivityEntry, escape: Escape, now: number): string => `
      <li class="row" data-kind="${escape(entry.kind)}" data-ok="${entry.ok ? 'yes' : 'no'}">
        <span class="when">${escape(clockOf(entry.at))}</span>
        <span class="kind">${escape(kindLabel(entry.kind))}</span>
        <span class="label" title="${escape(entry.label)}">${escape(entry.label)}</span>
        <span class="mark">${entry.ok ? '✓' : '✕'}</span>
        ${entry.detail === undefined ? '' : `<span class="detail">${escape(entry.detail)}</span>`}
      </li>`

/**
 * Grouped by day rather than listed flat: an activity log is read as "what happened this morning",
 * and a flat list makes that a scanning exercise.
 */
export const renderActivityPage = ({
  entries,
  notice,
  escape,
  style,
  now = Date.now(),
  filter = { kind: '', query: '' },
  total,
  window: windowSize,
  showClearConfirm = false
}: ActivityPageOptions): string => {
  const active = normaliseFilter(filter)
  const narrowed = active.kind !== null || active.query !== ''
  // A filter row rather than a javascript control: the page is a static document, so a filter is a link
  // and a reload keeps it. That also makes each state addressable, which a client-side toggle is not.
  const chips = ACTIVITY_KINDS.map((kind) => {
    const on = active.kind === kind
    const href = on ? '?' : `?kind=${kind}`
    return `<a class="chip" data-on="${on ? 'yes' : 'no'}" href="${href}">${escape(kindLabel(kind))}</a>`
  }).join(' ')
  const groups: Array<{ day: string; rows: string[] }> = []
  for (const entry of entries) {
    const day = dayOf(entry.at, now)
    const last = groups[groups.length - 1]
    if (last !== undefined && last.day === day) last.rows.push(row(entry, escape, now))
    else groups.push({ day, rows: [row(entry, escape, now)] })
  }

  // Cancelling the clear must not also drop the filter being looked at; that would answer a
  // different question than the one on screen.
  const keep = new URLSearchParams()
  if (active.kind !== null) keep.set('kind', active.kind)
  if (active.query !== '') keep.set('q', active.query)
  const cancelHref = keep.size === 0 ? '?' : `?${keep.toString()}`
  const body =
    entries.length === 0
      ? narrowed
        ? '<p class="empty">没有符合条件的记录。<a href="?">看全部</a></p>'
        : '<p class="empty">还没有活动记录。打开页面或让 Agent 干活之后，这里会开始记事。</p>'
      : groups
          .map(
            (group) => `
    <section>
      <h2>${escape(group.day)}</h2>
      <ul class="items">${group.rows.join('')}
      </ul>
    </section>`
          )
          .join('')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>活动记录</title>
<style>${style}</style>
</head>
<body>
  <main>
    <header>
      <h1>活动记录</h1>
      <p class="summary">${entries.length} 条${narrowed ? '（筛选后）' : ''}${windowSize !== undefined && total !== undefined && total > windowSize ? ` · 记录里还有 ${total - windowSize} 条没显示` : ''}${notice === '' ? '' : ' · ' + escape(notice)}</p>
      <form class="filters" method="get">
        <a class="chip" data-on="${active.kind === null && active.query === '' ? 'yes' : 'no'}" href="?">全部</a>
        ${chips}
        <input class="query" name="q" placeholder="搜标签或地址" type="search" value="${escape(active.query)}">
        ${active.kind === null ? '' : `<input name="kind" type="hidden" value="${escape(active.kind)}">`}
      </form>
      ${entries.length === 0
        ? ''
        : showClearConfirm
          ? `<a class="danger" href="?action=clear&confirm=yes">确认清空记录</a> <a class="quiet" href="${cancelHref}">取消</a>`
          : '<a class="danger" href="?action=clear">清空记录</a>'}
    </header>
    ${body}
  </main>
</body>
</html>`
}

/** Page rules, using only variables the caller defined. */
export const ACTIVITY_CSS = `
  .summary { margin: 0 0 18px; color: var(--ink-muted); font-size: 13px; }
  section { margin-top: 18px; }
  h2 { margin: 0 0 8px; font-size: 13px; color: var(--ink-muted); font-weight: 600; }
  .items { display: flex; flex-direction: column; gap: 4px; padding: 0; margin: 0; list-style: none; }
  .row {
    display: grid; grid-template-columns: 48px 44px minmax(0, 1fr) 20px; align-items: center; gap: 10px;
    padding: 6px 12px; border: 1px solid var(--separator); border-radius: var(--radius-sm); background: var(--surface);
  }
  .row[data-ok='no'] { border-color: var(--danger-line); background: var(--danger-surface); }
  .when, .kind { color: var(--ink-faint); font-size: 12px; }
  /* Chips reuse the token layer: no new colours, no new spacing scale. */
  .filters { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 0 0 8px; }
  .chip { color: var(--ink-muted); text-decoration: none; border: 1px solid var(--surface-raised); border-radius: 4px; padding: 2px 6px; font-size: 13px; }
  .chip[data-on='yes'] { color: var(--ink); border-color: var(--accent); }
  .query { background: transparent; border: 1px solid var(--surface-raised); border-radius: 4px; color: var(--ink); font-size: 13px; padding: 2px 6px; }
  .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
  .mark { color: var(--ink-faint); font-size: 12px; text-align: center; }
  .row[data-ok='no'] .mark { color: var(--danger-text); }
  .detail { grid-column: 3 / -1; color: var(--ink-faint); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .danger { display: inline-flex; align-items: center; height: 36px; padding: 0 12px; border-radius: var(--radius-sm); font-size: 12px; text-decoration: none; border: 1px solid var(--danger); color: var(--danger-text); background: var(--danger-surface); }
  .empty { margin-top: 30px; padding: 24px; text-align: center; border: 1px dashed var(--border); border-radius: var(--radius-md); color: var(--ink-faint); }
`

/**
 * The activity page: what the browser did, what it added up to, and what the
 * background model understood from it.
 *
 * Three sections and the log, because they answer three different questions:
 *   Overview  "what happened in the last few days"
 *   Threads   "what am I in the middle of"
 *   Notes     "what was that block of work, in one sentence"
 *   Log       the original scanned list of events, kept because a note is an
 *             interpretation and the facts under it must remain inspectable.
 *
 * The page is a static document: every state is a URL, so a link is a filter, a
 * reload keeps it, and no client script is needed to switch sections.
 *
 * `escape` and `style` are injected: `index.ts` owns the only html escaper and
 * the only copy of the palette, and a second copy of either is how the two
 * drift apart silently.
 */
import type { ActivityEntry } from './activity-log'
import { ACTIVITY_KINDS, normaliseFilter } from './activity-filter'
import type {
  ActivityNote,
  ActivityOverview,
  ActivityThread,
  NoteStatus,
  ObserverStatus,
  ThreadStatus
} from '../shared/activity'
import { fill, pageCopy, type PageCopy, type PageLanguage } from '../shared/page-copy'
import type { QueuedSiteJob, SiteJobKind } from '../shared/site-jobs'

export type Escape = (value: string) => string

export type ActivityView = 'overview' | 'threads' | 'notes' | 'log'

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
  lang?: PageLanguage
  /** Which section the URL asked for. Direct calls default to the log, the original page. */
  view?: ActivityView | undefined
  overview?: ActivityOverview | undefined
  threads?: readonly ActivityThread[] | undefined
  notes?: readonly ActivityNote[] | undefined
  /** Observer state, so every section can say why a summary is missing. */
  observer?: ObserverStatus | undefined
  /** Work site learning queued for an unattended run; shown in the overview. */
  siteJobs?: readonly QueuedSiteJob[] | undefined
}

const kindLabel = (kind: ActivityEntry['kind'], copy: PageCopy['activity']): string => {
  if (kind === 'tool') return copy.tool
  if (kind === 'navigate') return copy.navigate
  if (kind === 'permission') return copy.permission
  return copy.download
}

const noteStatusLabel = (status: NoteStatus, copy: PageCopy['activity']): string => {
  if (status === 'ongoing') return copy.statusOngoing
  if (status === 'abandoned') return copy.statusAbandoned
  return copy.statusDone
}

const threadStatusLabel = (status: ThreadStatus, copy: PageCopy['activity']): string =>
  status === 'shelved' ? copy.statusShelved : noteStatusLabel(status, copy)

/** Seconds-granularity time, local, without a locale dependency: `HH:MM`. */
export const clockOf = (at: number): string => {
  const date = new Date(at)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

/** `今天 / 昨天 / 10月16日`, so a long list does not repeat one date on every row. */
export const dayOf = (at: number, now: number, lang: PageLanguage = 'zh-CN'): string => {
  const copy = pageCopy(lang).activity
  const date = new Date(at)
  const today = new Date(now)
  const sameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

  if (sameDay(date, today)) return copy.today
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000)
  if (sameDay(date, yesterday)) return copy.yesterday
  return fill(copy.monthDay, { month: date.getMonth() + 1, day: date.getDate() })
}

const row = (entry: ActivityEntry, escape: Escape, now: number, copy: PageCopy['activity']): string => `
      <li class="row" data-kind="${escape(entry.kind)}" data-ok="${entry.ok ? 'yes' : 'no'}">
        <span class="when">${escape(clockOf(entry.at))}</span>
        <span class="kind">${escape(kindLabel(entry.kind, copy))}</span>
        <span class="label" title="${escape(entry.label)}">${escape(entry.label)}</span>
        <span class="mark">${entry.ok ? '✓' : '✕'}</span>
        ${entry.detail === undefined ? '' : `<span class="detail">${escape(entry.detail)}</span>`}
      </li>`

const logBody = (
  entries: readonly ActivityEntry[],
  narrowed: boolean,
  escape: Escape,
  now: number,
  lang: PageLanguage,
  copy: PageCopy['activity']
): string => {
  if (entries.length === 0) {
    return narrowed
      ? `<p class="empty">${escape(copy.emptyMatch)} <a href="?view=log">${escape(copy.seeAll)}</a></p>`
      : `<p class="empty">${escape(copy.emptyNone)}</p>`
  }
  const groups: Array<{ day: string; rows: string[] }> = []
  for (const entry of entries) {
    const day = dayOf(entry.at, now, lang)
    const last = groups[groups.length - 1]
    if (last !== undefined && last.day === day) last.rows.push(row(entry, escape, now, copy))
    else groups.push({ day, rows: [row(entry, escape, now, copy)] })
  }
  return groups
    .map(
      (group) => `
    <section>
      <h2>${escape(group.day)}</h2>
      <ul class="items">${group.rows.join('')}
      </ul>
    </section>`
    )
    .join('')
}

const noteCard = (
  note: ActivityNote,
  escape: Escape,
  now: number,
  lang: PageLanguage,
  copy: PageCopy['activity'],
  view: ActivityView
): string => {
  const host = note.hosts[0]
  return `
      <li class="card" data-status="${escape(note.status)}">
        <div class="goal">${escape(note.goal)} <span class="badge">${escape(noteStatusLabel(note.status, copy))}</span></div>
        <p class="summary-text">${escape(note.summary)}</p>
        <div class="meta">
          <span>${escape(dayOf(note.startedAt, now, lang))} ${escape(clockOf(note.startedAt))}</span>
          <span>${escape(fill(copy.pagesCount, { count: note.pages.length }))}</span>
          ${host === undefined ? '' : `<span>${escape(note.hosts.join(' · '))}</span>`}
          ${host === undefined ? '' : `<a class="quiet" href="?view=${view}&amp;action=exclude&amp;site=${encodeURIComponent(host)}">${escape(copy.exclude)}</a>`}
        </div>
        ${note.pages.length === 0
          ? ''
          : `<ul class="pages">${note.pages
              .slice(0, 5)
              .map((page) => `<li><a href="${escape(page.url)}">${escape(page.title === '' ? page.url : page.title)}</a></li>`)
              .join('')}</ul>`}
      </li>`
}

const jobKindLabel = (kind: SiteJobKind, copy: PageCopy['activity']): string =>
  kind === 'recon' ? copy.jobRecon : kind === 'command' ? copy.jobCommand : copy.jobVerify

const siteJobsBody = (
  jobs: readonly QueuedSiteJob[],
  escape: Escape,
  copy: PageCopy['activity']
): string => {
  if (jobs.length === 0) return ''
  return `
    <section>
      <h2>${escape(copy.siteJobs)}</h2>
      <ul class="cards">${jobs
        .map(
          (job) => `
      <li class="card" data-kind="${escape(job.kind)}">
        <div class="goal">${escape(job.site)} <span class="badge">${escape(jobKindLabel(job.kind, copy))}</span></div>
        <p class="summary-text">${escape(job.task)}</p>
      </li>`
        )
        .join('')}
      </ul>
    </section>`
}

const overviewBody = (
  overview: ActivityOverview,
  escape: Escape,
  now: number,
  lang: PageLanguage,
  copy: PageCopy['activity']
): string => {
  if (overview.days.length === 0) return `<p class="empty">${escape(copy.overviewEmpty)}</p>`
  return overview.days
    .map((day) => {
      const at = new Date(`${day.date}T12:00:00`).getTime()
      const notes = day.notes
        .map((note) => noteCard(note, escape, now, lang, copy, 'overview'))
        .join('')
      const pending = day.pending
        .map(
          (block) => `
      <li class="card pending" data-state="${escape(block.state)}">
        <div class="goal">${escape(fill(copy.pending, { pages: block.pages.length }))}</div>
        <div class="meta">
          <span>${escape(clockOf(block.startedAt))}–${escape(clockOf(block.endedAt))}</span>
          <span>${block.state === 'failed' ? escape(copy.failedBlock) : escape(copy.waiting)}</span>
          <span>${escape(block.pages.map((page) => page.host).slice(0, 3).join(' · '))}</span>
          ${block.state === 'open'
            ? `<a class="quiet" href="?view=overview&amp;action=flush">${escape(copy.summarizeNow)}</a>`
            : ''}
        </div>
      </li>`
        )
        .join('')
      return `
    <section>
      <h2>${escape(dayOf(at, now, lang))}</h2>
      <ul class="cards">${notes}${pending}
      </ul>
    </section>`
    })
    .join('')
}

const threadsBody = (
  threads: readonly ActivityThread[],
  escape: Escape,
  now: number,
  lang: PageLanguage,
  copy: PageCopy['activity']
): string => {
  if (threads.length === 0) return `<p class="empty">${escape(copy.threadsEmpty)}</p>`
  return `
    <ul class="cards">${threads
      .map(
        (thread) => `
      <li class="card" data-status="${escape(thread.status)}">
        <div class="goal">${escape(thread.title)} <span class="badge">${escape(threadStatusLabel(thread.status, copy))}</span></div>
        ${thread.progress === '' ? '' : `<p class="summary-text">${escape(thread.progress)}</p>`}
        <div class="meta">
          <span>${escape(fill(copy.notesCount, { count: thread.noteCount }))}</span>
          <span>${escape(dayOf(thread.lastActiveAt, now, lang))} ${escape(clockOf(thread.lastActiveAt))}</span>
        </div>
      </li>`
      )
      .join('')}
    </ul>`
}

const notesBody = (
  notes: readonly ActivityNote[],
  escape: Escape,
  now: number,
  lang: PageLanguage,
  copy: PageCopy['activity']
): string => {
  if (notes.length === 0) return `<p class="empty">${escape(copy.notesEmpty)}</p>`
  return `
    <ul class="cards">${notes.map((note) => noteCard(note, escape, now, lang, copy, 'notes')).join('')}
    </ul>`
}

const observerLine = (
  observer: ObserverStatus | undefined,
  escape: Escape,
  view: ActivityView,
  copy: PageCopy['activity'],
  lang: PageLanguage
): string => {
  if (observer === undefined) return ''
  if (observer.error !== null) {
    const settingsHint = lang === 'zh-CN'
      ? '后台笔记与站点学习使用的模型在 设置 › Agent › 模型 里指定。'
      : 'Background notes and site learning use the model chosen in Settings › Agent › Models.'
    return `
      <div class="notice" role="status">
        <strong>${escape(copy.summaryFailed)}</strong>${escape(observer.error)}
        <div class="notice-links">
          <a href="?view=${view}&amp;action=retry">${escape(copy.tryAgain)}</a>
          <a href="?view=${view}&amp;action=settings">${escape(copy.openModelSettings)}</a>
        </div>
        <p class="hint">${escape(settingsHint)}</p>
      </div>`
  }
  if (observer.state === 'working') {
    return `<div class="notice quiet-notice">${escape(copy.observerWorking)}</div>`
  }
  if (observer.queued > 0) {
    return `<div class="notice quiet-notice">${escape(fill(copy.observerQueued, { count: observer.queued }))}</div>`
  }
  return ''
}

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
  lang = 'zh-CN',
  view = 'log',
  overview,
  threads,
  notes,
  observer,
  siteJobs = []
}: ActivityPageOptions): string => {
  const { htmlLang, activity: copy } = pageCopy(lang)
  const active = normaliseFilter(filter)
  const narrowed = active.kind !== null || active.query !== ''
  const shownThreads = threads ?? overview?.threads ?? []
  const shownNotes = notes ?? overview?.days.flatMap((day) => day.notes) ?? []
  const observerStatus = observer ?? overview?.observer
  const hasAny =
    entries.length > 0 ||
    shownThreads.length > 0 ||
    shownNotes.length > 0 ||
    (overview?.days.length ?? 0) > 0

  // A filter row rather than a javascript control: the page is a static document, so a filter is a link
  // and a reload keeps it. That also makes each state addressable, which a client-side toggle is not.
  const chips = ACTIVITY_KINDS.map((kind) => {
    const on = active.kind === kind
    const href = on ? '?view=log' : `?view=log&amp;kind=${kind}`
    return `<a class="chip" data-on="${on ? 'yes' : 'no'}" href="${href}">${escape(kindLabel(kind, copy))}</a>`
  }).join(' ')
  const tabs: Array<{ id: ActivityView; label: string }> = [
    { id: 'overview', label: copy.overview },
    { id: 'threads', label: copy.threads },
    { id: 'notes', label: copy.notes },
    { id: 'log', label: copy.log }
  ]
  const tabLinks = tabs
    .map(
      (tab) =>
        `<a class="tab" data-on="${view === tab.id ? 'yes' : 'no'}" href="?view=${tab.id}">${escape(tab.label)}</a>`
    )
    .join(' ')

  const body =
    view === 'overview'
      ? `${siteJobsBody(siteJobs, escape, copy)}${
          overview === undefined
            ? siteJobs.length === 0
              ? `<p class="empty">${escape(copy.overviewEmpty)}</p>`
              : ''
            : overviewBody(overview, escape, now, lang, copy)
        }`
      : view === 'threads'
        ? threadsBody(shownThreads, escape, now, lang, copy)
        : view === 'notes'
          ? notesBody(shownNotes, escape, now, lang, copy)
          : logBody(entries, narrowed, escape, now, lang, copy)

  const logSummary = `${escape(fill(copy.count, { count: entries.length }))}${narrowed ? escape(copy.filtered) : ''}${
    windowSize !== undefined && total !== undefined && total > windowSize
      ? ' · ' + escape(fill(copy.hidden, { count: total - windowSize }))
      : ''
  }`
  const summary =
    view === 'threads'
      ? escape(fill(copy.threadsCount, { count: shownThreads.length }))
      : view === 'notes'
        ? escape(fill(copy.notesCount, { count: shownNotes.length }))
        : view === 'overview'
          ? ''
          : logSummary
  const more = view === 'overview' && overview?.more === true
    ? `<p class="hint">${escape(copy.olderHidden)}</p>`
    : ''
  const filterForm =
    view === 'log'
      ? `<form class="filters" method="get">
        <input type="hidden" name="view" value="log">
        <a class="chip" data-on="${active.kind === null && active.query === '' ? 'yes' : 'no'}" href="?view=log">${escape(copy.all)}</a>
        ${chips}
        <input class="query" name="q" placeholder="${escape(copy.queryPlaceholder)}" type="search" value="${escape(active.query)}">
        ${active.kind === null ? '' : `<input name="kind" type="hidden" value="${escape(active.kind)}">`}
      </form>`
      : ''

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(copy.title)}</title>
<style>${style}</style>
</head>
<body>
  <main>
    <header>
      <h1>${escape(copy.title)}</h1>
      <nav class="tabs">${tabLinks}</nav>
      ${summary === '' ? '' : `<p class="summary">${summary}</p>`}
      ${notice === '' ? '' : `<p class="notice quiet-notice">${escape(notice)}</p>`}
      ${observerLine(observerStatus, escape, view, copy, lang)}
      ${more}
      ${filterForm}
      ${hasAny ? `<a class="danger" href="?view=${view}&amp;action=clear">${escape(copy.clear)}</a>` : ''}
    </header>
    ${body}
  </main>
</body>
</html>`
}

/** Page rules, using only variables the caller defined. */
export const ACTIVITY_CSS = `
  .summary { margin: 0 0 18px; color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); }
  .hint { margin: 0; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .tabs { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 14px; }
  .tab { color: var(--ink-muted); text-decoration: none; border: 1px solid transparent; border-radius: var(--radius-sm); padding: 3px 8px; font-size: calc(13px * var(--font-scale)); }
  .tab[data-on='yes'] { color: var(--ink); border-color: var(--accent); background: var(--surface); }
  .notice { margin: 0 0 14px; padding: 10px 12px; border: 1px solid var(--danger-line); border-radius: var(--radius-sm); background: var(--danger-surface); color: var(--danger-text); font-size: calc(13px * var(--font-scale)); }
  .notice.quiet-notice { border-color: var(--separator); background: var(--surface); color: var(--ink-muted); }
  .notice-links { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 6px; }
  .notice a, .quiet { color: var(--accent); text-decoration: none; font-size: calc(12px * var(--font-scale)); }
  section { margin-top: 18px; }
  h2 { margin: 0 0 8px; font-size: calc(13px * var(--font-scale)); color: var(--ink-muted); font-weight: 600; }
  .items { display: flex; flex-direction: column; gap: 4px; padding: 0; margin: 0; list-style: none; }
  .cards { display: flex; flex-direction: column; gap: 8px; padding: 0; margin: 0; list-style: none; }
  .card { padding: 10px 12px; border: 1px solid var(--separator); border-radius: var(--radius-sm); background: var(--surface); }
  .card.pending { border-style: dashed; }
  .card[data-status='ongoing'] { border-color: var(--accent); }
  .goal { font-size: calc(14px * var(--font-scale)); color: var(--ink); }
  .badge { margin-left: 6px; padding: 1px 6px; border: 1px solid var(--surface-raised); border-radius: 4px; color: var(--ink-faint); font-size: calc(11px * var(--font-scale)); vertical-align: 1px; }
  .summary-text { margin: 6px 0 0; color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); line-height: 1.5; }
  .meta { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 6px; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .pages { margin: 6px 0 0; padding-left: 18px; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .pages a { color: var(--ink-muted); text-decoration: none; }
  .row {
    display: grid; grid-template-columns: 48px 44px minmax(0, 1fr) 20px; align-items: center; gap: 10px;
    padding: 6px 12px; border: 1px solid var(--separator); border-radius: var(--radius-sm); background: var(--surface);
  }
  .row[data-ok='no'] { border-color: var(--danger-line); background: var(--danger-surface); }
  .when, .kind { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  /* Chips reuse the token layer: no new colours, no new spacing scale. */
  .filters { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 0 0 8px; }
  .chip { color: var(--ink-muted); text-decoration: none; border: 1px solid var(--surface-raised); border-radius: 4px; padding: 2px 6px; font-size: calc(13px * var(--font-scale)); }
  .chip[data-on='yes'] { color: var(--ink); border-color: var(--accent); }
  .query { background: transparent; border: 1px solid var(--surface-raised); border-radius: 4px; color: var(--ink); font-size: calc(13px * var(--font-scale)); padding: 2px 6px; }
  .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(13px * var(--font-scale)); }
  .mark { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); text-align: center; }
  .row[data-ok='no'] .mark { color: var(--danger-text); }
  .detail { grid-column: 3 / -1; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .danger { display: inline-flex; align-items: center; height: 36px; padding: 0 12px; border-radius: var(--radius-sm); font-size: calc(12px * var(--font-scale)); text-decoration: none; border: 1px solid var(--danger); color: var(--danger-text); background: var(--danger-surface); }
  .empty { margin-top: 30px; padding: 24px; text-align: center; border: 1px dashed var(--border); border-radius: var(--radius-md); color: var(--ink-faint); font-size: calc(16px * var(--font-scale)); }
`

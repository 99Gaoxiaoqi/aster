/**
 * `aster://activity` - the activity document.
 *
 * The page is a GET that writes: its links are `?action=clear|retry|flush|settings|exclude`, which is why
 * this function used to live inside `bootstrap` (it needed the store, the runtime and the undo slot). It now
 * takes two things instead: `data`, which only reads, and `commands`, which only writes. `protocol/pages/`
 * therefore names neither the runtime nor the manager - the shape #110 was written for.
 *
 * Copy stays here because the language does: a command answers with a word, the page turns it into a sentence.
 */
import { ACTIVITY_WINDOW, filterActivity } from '../../activity-filter'
import { ACTIVITY_CSS, renderActivityPage, type ActivityView } from '../../activity-page'
import type { ActivityPageData, AsterPageDeps } from '../types'
import type { ActivityCommands } from '../../activity-commands'
import { fill, pageCopy } from '../../../shared/page-copy'


export type ActivityPageDeps = Pick<AsterPageDeps, 'pageLanguage' | 'pageFontScale' | 'pageTokens' | 'escapeHtml'> & {
  data: ActivityPageData
  commands: ActivityCommands
}

export function activityPage(url: URL, deps: ActivityPageDeps): Response {
  const lang = deps.pageLanguage()
  const copy = pageCopy(lang).activity
  const requested = url.searchParams.get('view') ?? 'overview'
  const view: ActivityView =
    requested === 'threads' || requested === 'notes' || requested === 'log' ? requested : 'overview'

  let notice = ''
  const action = url.searchParams.get('action') ?? ''
  if (action === 'clear') {
    deps.commands.clear()
    notice = copy.noticeCleared
  } else if (action === 'retry') {
    deps.commands.retry()
    notice = copy.retryNotice
  } else if (action === 'flush') {
    deps.commands.flush()
    notice = copy.summarizeStarted
  } else if (action === 'settings') {
    // Settings is a dialog in the shell, not a document; the shell already owns one action channel for it.
    deps.commands.openSettings()
  } else if (action === 'exclude') {
    const outcome = deps.commands.exclude(url.searchParams.get('site') ?? '')
    if (outcome.kind === 'excluded' && outcome.site !== '') notice = fill(copy.excludedNotice, { site: outcome.site })
  }

  // The filters come from the url, so the page stays a static document: a link is a filter, and reloading
  // the page keeps it. `filterActivity` decides; this only reads the two parameters.
  const kind = url.searchParams.get('kind') ?? ''
  const query = url.searchParams.get('q') ?? ''
  // One read, then both numbers from it: the page says "12 条（全部 480 条）", and two reads taken a moment
  // apart can disagree - the same shape as a count and a list from different instants reported as one fact.
  const all = deps.data.entries()
  const shown = all.slice(0, ACTIVITY_WINDOW)
  const overview = view === 'overview' ? deps.data.overview() : undefined
  const threads = view === 'threads' ? deps.data.threads() : undefined
  const notes = view === 'notes' ? deps.data.notes() : undefined
  const observer = overview?.observer ?? deps.data.observer()

  const html = renderActivityPage({
    entries: filterActivity(shown, { kind, query }),
    filter: { kind, query },
    total: all.length,
    window: shown.length,
    notice,
    view,
    overview,
    threads,
    notes,
    observer,
    siteJobs: deps.data.siteJobs(),
    escape: deps.escapeHtml,
    style: deps.pageTokens(deps.pageFontScale()) + ACTIVITY_CSS,
    lang
  })
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

/** The route-table adapter: the root's deps object, narrowed to what this page is allowed to see. */
export const activityPageRoute = (url: URL, deps: AsterPageDeps): Response =>
  activityPage(url, {
    pageLanguage: deps.pageLanguage,
    pageFontScale: deps.pageFontScale,
    pageTokens: deps.pageTokens,
    escapeHtml: deps.escapeHtml,
    data: deps.activityData,
    commands: deps.activityCommands
  })

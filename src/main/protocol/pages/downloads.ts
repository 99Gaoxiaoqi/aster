/**
 * `aster://downloads` - the downloads document.
 *
 * Every link on it writes (`?action=forget|clear|reveal|open|cancel|media`), which is why it used to be
 * nested inside `bootstrap`: it reached the store, the shell and the media manager directly. It now takes
 * `data` (reads) and `commands` (writes), so nothing in `protocol/pages/` names the media manager - P1.
 *
 * The failure sentence for a media download stays here, unchanged from #84: a page that says "started" when
 * the run refused would be the same lie in a different place.
 */
import { DOWNLOADS_CSS, renderDownloadsPage } from '../../downloads-page'
import type { AsterPageDeps } from '../types'
import type { DownloadsCommands, DownloadsPageData } from '../../downloads-commands'
import type { MediaQuality } from '../../../shared/media'
import { fill, pageCopy } from '../../../shared/page-copy'

export type DownloadsPageDeps = Pick<AsterPageDeps, 'pageLanguage' | 'pageFontScale' | 'pageTokens' | 'escapeHtml'> & {
  data: DownloadsPageData
  commands: DownloadsCommands
}

export async function downloadsPage(url: URL, deps: DownloadsPageDeps): Promise<Response> {
  const lang = deps.pageLanguage()
  const copy = pageCopy(lang).downloads
  const action = url.searchParams.get('action') ?? ''
  let notice = ''

  if (action === 'forget') {
    const outcome = deps.commands.forget(url.searchParams.get('id') ?? '')
    notice = outcome.kind === 'gone' ? copy.noticeGone : copy.noticeForgotten
  } else if (action === 'clear') {
    deps.commands.clear()
    notice = copy.noticeCleared
  } else if (action === 'reveal') {
    const outcome = await deps.commands.reveal(url.searchParams.get('id') ?? '')
    notice = outcome.kind === 'revealed' ? copy.noticeRevealed : copy.noticeMissing
  } else if (action === 'open') {
    const outcome = await deps.commands.open(url.searchParams.get('id') ?? '')
    if (outcome.kind === 'opened') notice = copy.noticeOpened
    else if (outcome.kind === 'openFailed') notice = fill(copy.noticeOpenFailed, { detail: outcome.detail })
    else notice = copy.noticeMissing
  } else if (action === 'cancel') {
    const outcome = deps.commands.cancel(url.searchParams.get('id') ?? '')
    notice =
      outcome.kind === 'cancelled'
        ? copy.noticeCancelled
        : outcome.kind === 'ended'
          ? copy.noticeEnded
          : copy.noticeMissing
  } else if (action === 'media') {
    const tabId = Number(url.searchParams.get('tab'))
    const itemId = url.searchParams.get('item') ?? ''
    const raw = url.searchParams.get('quality')
    const quality: MediaQuality = raw === 'audio' || raw === '1080' || raw === '720' || raw === '480' ? raw : 'best'
    const outcome = await deps.commands.startMedia(tabId, itemId, quality)
    notice =
      outcome.kind === 'mediaStarted'
        ? copy.mediaStarted
        : outcome.kind === 'mediaFailed'
          ? fill(copy.mediaFailed, { detail: outcome.detail })
          : copy.mediaFailed
  }

  const html = renderDownloadsPage({
    downloads: [...deps.data.rows()],
    media: deps.data.media(),
    notice,
    escape: deps.escapeHtml,
    style: deps.pageTokens(deps.pageFontScale()) + DOWNLOADS_CSS,
    lang
  })
  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
  })
}

/** The route-table adapter: the root's deps object, narrowed to what this page is allowed to see. */
export const downloadsPageRoute = (url: URL, deps: AsterPageDeps): Promise<Response> =>
  downloadsPage(url, {
    pageLanguage: deps.pageLanguage,
    pageFontScale: deps.pageFontScale,
    pageTokens: deps.pageTokens,
    escapeHtml: deps.escapeHtml,
    data: deps.downloadsData,
    commands: deps.downloadsCommands
  })

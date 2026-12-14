/**
 * `aster://reader?id=...` - the reading view for an article that was extracted from a page.
 *
 * The article is looked up on every window's manager by id; a missing one is a notice with the reason,
 * not a 404, because the person is already looking at the reader address.
 */

import { READER_CSS, renderReaderNotice, renderReaderPage } from '../../reader'
import type { AsterPageDeps } from '../types'

export function readerPage(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  const id = Number(url.searchParams.get('id') ?? '')
  const article = Number.isFinite(id)
    ? deps.windows().all().map((entry) => entry.value.browser.pages.readerArticle(id)).find((value) => value !== undefined)
    : undefined
  const reason = url.searchParams.get('reason')
  const html =
    article === undefined
      ? renderReaderNotice(
          reason ?? '这篇文章的内容已经被回收了：重新打开一次阅读模式即可。',
          deps.pageTokens(deps.pageFontScale()) + READER_CSS
        )
      : renderReaderPage(article, deps.pageTokens(deps.pageFontScale()) + READER_CSS)
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

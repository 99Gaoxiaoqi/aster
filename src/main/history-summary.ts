import { fill, type PageCopy } from '../shared/page-copy'

/**
 * The one-line summary above the history list.
 *
 * `notice` is plain text from the route ("removed", "not found", a migration problem). It is inserted
 * first and the finished sentence is escaped once: escaping the notice separately produced visible
 * `&amp;`/`&quot;` for any title or problem that contained a quote.
 */
export const historySummary = (
  copy: PageCopy['history'],
  notice: string,
  total: number,
  shown: number,
  escape: (value: string) => string
): string =>
  escape(
    fill(copy.summary, {
      notice: notice === '' ? '' : notice + ' ',
      total,
      shown
    })
  )

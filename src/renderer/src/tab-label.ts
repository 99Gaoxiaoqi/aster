import type { TabInfo } from '../../shared/types'

/** One translator, as far as this file cares. */
type Translate = (key: string, params?: Record<string, string | number>) => string

/**
 * What a tab is called, in the interface's own language.
 *
 * A shell page has no document, so it has no title to read: main leaves it empty on purpose rather than
 * hard-coding one of the two languages into the session file. The label therefore comes from the catalog,
 * which is also what makes switching the language rename the tab the way it renames every other word.
 */
export const tabLabel = (tab: Pick<TabInfo, 'shellPage' | 'title' | 'displayUrl'>, t: Translate): string => {
  if (tab.shellPage === 'skills') return t('skills.pageTitle')
  return tab.title || tab.displayUrl
}

import { SHELL_PAGE_URLS, type ShellPage } from './pages'

/**
 * One page, one tab - the identity of the page a tab is showing.
 *
 * Two surfaces open these pages (the sidebar toolbar, the command palette, a File-menu row, a Settings
 * button) and every one of them has to answer the same question first: "is it already open?" Answered
 * per surface, the answers drift - the footer's history button reused the one tab while `history:open`
 * created a new one on every press, so the same command produced one history page or five depending on
 * which door you came in.
 *
 * `shellPage` is the primary answer, because main already resolved the address there. It only covers
 * pages the shell draws itself (`aster://skills` is a tab with no document). The history page is a real
 * document served by main, so its tabs carry `shellPage: null` and the address is the only evidence -
 * matched by shape, the way `shellPageOf` matches, not by prefix: `aster://history`, `aster://history/`
 * and `aster://history?q=react` are one page, while `aster://historyfoo` is not a history page at all.
 *
 * Adding a page here means adding a tab identity, not adding a document: putting a real document in
 * `SHELL_PAGE_URLS` would stop main from loading it.
 */
export type PageKey = ShellPage | 'history'

/** The address each page is opened at. */
export const PAGE_URLS: Readonly<Record<PageKey, string>> = {
  skills: SHELL_PAGE_URLS.skills,
  history: 'aster://history'
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Shapes are built once: the addresses are constants, and a per-tab `RegExp` would be per-tab garbage. */
const SHAPES: ReadonlyArray<{ key: PageKey; pattern: RegExp }> = (Object.keys(PAGE_URLS) as PageKey[]).map(
  (key) => ({ key, pattern: new RegExp(`^${escape(PAGE_URLS[key])}/?(?:[?#].*)?$`, 'i') })
)

/** The page an address names, or null for an ordinary page. */
export const pageKeyOfUrl = (url: string): PageKey | null => {
  const trimmed = url.trim()
  for (const { key, pattern } of SHAPES) if (pattern.test(trimmed)) return key
  return null
}

/** The page a tab shows: what main resolved, else what its address names. */
export const pageKeyOf = (tab: { shellPage?: ShellPage | null; displayUrl: string }): PageKey | null =>
  tab.shellPage ?? pageKeyOfUrl(tab.displayUrl)

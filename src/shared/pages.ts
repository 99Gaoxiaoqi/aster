/**
 * The pages the shell draws itself, in the rectangle a tab's page would have had.
 *
 * Every tab today is a `WebContentsView`, a native layer above the window's DOM, so our own React
 * screens cannot live in one: they would be painted by a second renderer with no store, no toast and no
 * undo, and a second renderer is a second app. Kaze settled this the same way - its pages (skills,
 * scheduled, activity) are listed in `shared/pages.ts` and drawn by the shell in the browser panel while
 * the native view steps aside.
 *
 * So a tab may name a shell page instead of a document. The strip still holds an ordinary tab with an
 * `aster://` address, the session file still restores it, and main simply never puts that tab's view in
 * front: the shell draws the page in the same rectangle it reports as the content bounds.
 */

export type ShellPage = 'skills'

/** The address a shell page's tab carries, so the address bar and the session file can name it. */
export const SHELL_PAGE_URLS: Readonly<Record<ShellPage, string>> = { skills: 'aster://skills' }

/** The address a shell page is opened at. */
export const shellPageUrl = (page: ShellPage): string => SHELL_PAGE_URLS[page]

/**
 * The shell page an address names, or null for an ordinary page.
 *
 * Shape, not equality: Chromium reports a loaded internal address in its trailing-slash form, and a query
 * or fragment after it still names the same page (`aster://history?q=` already works that way).
 */
export const shellPageOf = (url: string): ShellPage | null => {
  const match = /^aster:\/\/([a-z-]+)\/?(?:[?#].*)?$/i.exec(url.trim())
  const name = match?.[1]?.toLowerCase()
  if (name === undefined) return null
  for (const [page, address] of Object.entries(SHELL_PAGE_URLS)) {
    if (address === `aster://${name}`) return page as ShellPage
  }
  return null
}

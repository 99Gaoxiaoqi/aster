// Page commands: print, view source, devtools.
//
// All three act on the page that is currently on screen, and all three need the main process: a
// WebContentsView's page cannot print or open devtools for itself through DOM APIs.
//
// The functions take a `WebContents` rather than reaching for a global active tab, so a caller can
// point them at whichever view it owns, and so a test can pass a stand-in.

export interface CommandableContents {
  isDestroyed(): boolean
  print(options?: { silent?: boolean; printBackground?: boolean }): void
  openDevTools(options?: { mode?: 'detach' | 'right' | 'bottom' | 'undocked' }): void
  isDevToolsOpened(): boolean
  closeDevTools(): void
  getURL(): string
  loadURL(url: string): Promise<void>
}

export type PageCommand = 'print' | 'viewSource' | 'devTools'

export const VIEW_SOURCE_PREFIX = 'view-source:'

/**
 * `view-source:` is a URL scheme, not a command: the page you look at is the one Chromium renders
 * for that prefix. Applying it twice gives a page whose text is "view-source:", so an already
 * prefixed URL is returned unchanged.
 */
export const viewSourceUrl = (url: string): string =>
  url.startsWith(VIEW_SOURCE_PREFIX) ? url : VIEW_SOURCE_PREFIX + url

/**
 * Why a command could not run at all, as opposed to running and doing nothing.
 *
 * A blank tab has no source to show and no page to print: refusing is more honest than opening
 * devtools on nothing, and the caller can say which of the two happened.
 */
export const refusalFor = (command: PageCommand, contents: CommandableContents): string | null => {
  if (contents.isDestroyed()) return 'the page has already been closed'
  const url = contents.getURL()
  if (url === '') return 'the page has no address yet'
  if (command === 'print' && url.startsWith('view-source:')) return 'a source view is not printable'
  return null
}

export interface PageCommandResult {
  readonly ran: boolean
  readonly detail: string
}

/** Runs one command against one page. Returns what happened instead of throwing at the caller. */
export const runPageCommand = (command: PageCommand, contents: CommandableContents): PageCommandResult => {
  const refusal = refusalFor(command, contents)
  if (refusal !== null) return { ran: false, detail: refusal }

  if (command === 'print') {
    contents.print({ printBackground: true })
    return { ran: true, detail: 'the print dialog was opened for the page' }
  }

  if (command === 'devTools') {
    // Toggling is the behaviour a keyboard shortcut needs: pressing it twice must close what it
    // opened, or the key only ever opens more windows.
    if (contents.isDevToolsOpened()) {
      contents.closeDevTools()
      return { ran: true, detail: 'devtools were closed' }
    }
    contents.openDevTools({ mode: 'right' })
    return { ran: true, detail: 'devtools were opened' }
  }

  void contents.loadURL(viewSourceUrl(contents.getURL())).catch(() => undefined)
  return { ran: true, detail: 'the page was replaced by its own source' }
}

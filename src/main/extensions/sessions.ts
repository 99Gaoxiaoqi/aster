/**
 * The browser's recently closed tabs as `chrome.sessions` sees them.
 *
 * Aster keeps a small stack of closed tabs for the new-tab page, newest first, one entry per url.
 * Chrome's list is the same idea with a different shape: a `sessionId` that `restore` takes back,
 * a `lastModified` in seconds, and a tab object.
 *
 * The sessionId is the url encoded with the close time. That is deliberately not an index into the
 * stack: an extension that holds an id across another close must still restore the tab it named, and
 * an index would silently point at a different page after the next close.
 */
export interface ClosedTab {
  url: string
  title: string
  closedAt: number
}

export interface ChromeSessionTab {
  sessionId: string
  index: number
  windowId: number
  pinned: boolean
  active: boolean
  highlighted: boolean
  selected: boolean
  incognito: boolean
  discarded: boolean
  autoDiscardable: boolean
  frozen: boolean
  groupId: number
  /** Present only when the calling extension may see the page (Chrome's rule). */
  url?: string
  title?: string
}

const MARK = 's_'

export const sessionIdFor = (tab: ClosedTab): string =>
  `${MARK}${tab.closedAt}_${Buffer.from(tab.url, 'utf8').toString('base64url')}`

/** What a sessionId names. Null for an id this build did not make (or a hand-written one). */
export const closedTabOf = (sessionId: string): ClosedTab | null => {
  if (!sessionId.startsWith(MARK)) return null
  const separator = sessionId.indexOf('_', MARK.length)
  if (separator < 0) return null
  const closedAt = Number(sessionId.slice(MARK.length, separator))
  if (!Number.isFinite(closedAt)) return null
  try {
    const url = Buffer.from(sessionId.slice(separator + 1), 'base64url').toString('utf8')
    return url === '' ? null : { url, title: url, closedAt }
  } catch {
    return null
  }
}

/**
 * chrome.sessions.getRecentlyClosed: latest first, at most `maxResults` (25 when omitted, and 25 is
 * Chrome's own MAX_SESSION_RESULTS - the API refuses more).
 *
 * `showsUrl` is the caller's visibility question: Chrome gives an extension a closed tab's address and
 * title only when it may see them (the `tabs` permission or a matching host permission). Passing the
 * answer in keeps the permission decision out of a model that has no session to ask.
 */
export const recentlyClosed = (
  closed: readonly ClosedTab[],
  options: { maxResults?: number; showsUrl: (url: string) => boolean } = {
    showsUrl: () => true
  }
): Array<Record<string, unknown>> =>
  [...closed]
    .sort((a, b) => b.closedAt - a.closedAt)
    .slice(0, Math.min(25, options.maxResults ?? 25))
    .map((tab) => {
      const sessionId = sessionIdFor(tab)
      const visible = options.showsUrl(tab.url)
      return {
        lastModified: Math.floor(tab.closedAt / 1000),
        tab: {
          sessionId,
          index: 0,
          windowId: -1,
          pinned: false,
          active: false,
          highlighted: false,
          selected: false,
          incognito: false,
          discarded: false,
          autoDiscardable: true,
          frozen: false,
          groupId: -1,
          ...(visible ? { url: tab.url, title: tab.title } : {})
        } satisfies ChromeSessionTab
      }
    })

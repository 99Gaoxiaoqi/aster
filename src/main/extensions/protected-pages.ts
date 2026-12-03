/**
 * Pages no extension may filter, as in Chrome: the Web Store.
 *
 * This is not politeness. The store page's own scripts wire its install button, and a content blocker
 * that hides them leaves a button that does nothing - an install that silently never starts, which
 * reads as the browser failing. Chrome protects these origins for the same reason.
 */
const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

export const protectedFromExtensions = (url: string): boolean => {
  const host = hostOf(url)
  if (host === 'chromewebstore.google.com') return true
  return host === 'chrome.google.com' && new URL(url).pathname.startsWith('/webstore')
}

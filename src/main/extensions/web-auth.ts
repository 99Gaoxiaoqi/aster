/**
 * `chrome.identity.launchWebAuthFlow`: a sign-in window that closes the moment the provider redirects
 * back to the extension's `chromiumapp.org` address.
 *
 * The window shares the browsing session, so a provider the user is already signed in to does not ask
 * again - the same reason Chrome's flow is not an offscreen load. A non-interactive request fails
 * instead of showing a window nobody can act in: Chrome's promise is "resolve only through user
 * interaction", and silently showing the UI would break the caller's assumption.
 */
import { BrowserWindow, type Session } from 'electron'

const TIMEOUT_MS = 10 * 60_000

export interface WebAuthDetails {
  url?: string
  interactive?: boolean
}

export function launchWebAuthFlow(
  session: Session,
  extensionId: string,
  details: WebAuthDetails
): Promise<string> {
  const url = String(details.url ?? '')
  if (!/^https?:\/\//i.test(url)) return Promise.reject(new Error('Authorization page must be http(s)'))
  const prefix = `https://${extensionId}.chromiumapp.org/`
  const interactive = details.interactive !== false

  const { promise, resolve, reject } = Promise.withResolvers<string>()
  let settled = false
  let timer: NodeJS.Timeout
  const win = new BrowserWindow({
    width: 520,
    height: 680,
    minWidth: 360,
    minHeight: 400,
    show: interactive,
    title: 'Sign in',
    autoHideMenuBar: true,
    fullscreenable: false,
    backgroundColor: '#bdd9fa', // colour-literal:ok #bdd9fa --backboard: the sign-in window paints before the provider's page

    webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false }
  })

  const finish = (error: Error | null, redirected?: string): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
    if (error !== null) reject(error)
    else resolve(redirected ?? '')
  }

  timer = setTimeout(() => finish(new Error('Authorization timed out.')), TIMEOUT_MS)
  timer.unref()

  const check = (event: { preventDefault(): void }, target: string): void => {
    if (!target.startsWith(prefix)) return
    // A redirect to chromiumapp.org is the answer: the browser would otherwise load a page that
    // does not exist (or worse, whatever the extension id resolves to on the network).
    event.preventDefault()
    finish(null, target)
  }
  win.webContents.on('will-redirect', (event, target) => check(event, target))
  win.webContents.on('will-navigate', (event, target) => check(event, target))
  win.on('closed', () => finish(new Error('The user did not approve access.')))
  if (!interactive) {
    win.webContents.once('did-finish-load', () => finish(new Error('User interaction required.')))
  }
  win.webContents.loadURL(url).catch(() => {
    // The success path aborts the load with the redirect above; a second rejection here is noise.
    if (!settled && !interactive) finish(new Error('User interaction required.'))
  })
  return promise
}

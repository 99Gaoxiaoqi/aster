/**
 * One page load, for evidence only: a hidden window in a named session, the identity strings its DOM
 * shows, then the window is destroyed. The blank half of the comparison gets a throwaway in-memory
 * session so it cannot see the user's cookies; the user half gets the browsing session so a site that
 * requires the sign-in still renders.
 *
 * A load that fails, redirects to a captcha, or takes longer than the timeout is `null`: "the page
 * did not tell" is a reason to keep the previous verdict, not to claim signed out.
 */
import { BrowserWindow, session as electronSession, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { IDENTITY_SCRIPT, identityTokens } from './signin-identity'

const LOAD_TIMEOUT_MS = 25_000
const READ_TIMEOUT_MS = 8_000

const within = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  const timeout = Promise.withResolvers<T>()
  const timer = setTimeout(() => timeout.reject(new Error('the page did not answer in time')), ms)
  try {
    return await Promise.race([work, timeout.promise])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * What the page shows as identity in `target`'s session, or null when it could not be read.
 *
 * The window is hidden and destroyed in `finally`; nothing is added to the window registry, so it is
 * not a tab, not restorable and not visible to the agent.
 */
export const readPageIdentity = async (
  target: Session,
  url: string,
  timeoutMs = LOAD_TIMEOUT_MS
): Promise<string[] | null> => {
  if (!/^https?:\/\//i.test(url)) return null
  let win: BrowserWindow | null = null
  try {
    win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      backgroundColor: '#f5f5f5', // colour-literal:ok #f5f5f5 --backboard: the hidden probe paints the same board as every other window before its page loads
      webPreferences: {
        session: target,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    win.webContents.setAudioMuted(true)
    const contents = win.webContents
    const loaded = Promise.withResolvers<void>()
    contents.once('did-finish-load', () => loaded.resolve())
    contents.once('did-fail-load', (_event, code, description, _validated, isMainFrame) => {
      // -3 is ERR_ABORTED, which every redirect produces on the way to a real page.
      if (isMainFrame && code !== -3) loaded.reject(new Error(description))
    })
    void contents.loadURL(url).catch(loaded.reject)
    await within(loaded.promise, timeoutMs)
    if (win.isDestroyed()) return null
    const raw = await within(contents.executeJavaScript(IDENTITY_SCRIPT, false), READ_TIMEOUT_MS)
    return identityTokens(raw)
  } catch {
    return null
  } finally {
    if (win !== null && !win.isDestroyed()) win.destroy()
  }
}

/** A session with no cookies and no disk: the stranger's view of the same page. */
export const blankSession = (): Session =>
  electronSession.fromPartition(`aster-signin-probe-${randomUUID()}`, { cache: false })

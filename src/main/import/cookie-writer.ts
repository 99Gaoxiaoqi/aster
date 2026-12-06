/**
 * Writing imported cookies into a session through DevTools' protocol.
 *
 * Electron's `session.cookies.set` looks like the obvious API and is the wrong one for this job: it has no
 * field for a cookie's partition (CHIPS), priority, or the scheme and port it was set from, so those
 * cookies arrive widened or reshaped. `Network.setCookie` takes Chromium's own cookie parameters.
 *
 * The writer is a hidden `WebContentsView` on the target session, never shown and closed on every path.
 * Cookies already present in the session are left alone: the person may have signed in again here, and
 * the import is not newer than their sign-in.
 */
import { WebContentsView, type Session } from 'electron'

import type { ImportedCookie } from './cookies'
import { cookieIdentity } from './cookies'

export interface CookieWriteReport {
  imported: number
  alreadyPresent: number
  rejected: number
  /** The refusals, by Chromium's reason, for the category's sentence - never a cookie's name or value. */
  reasons: string[]
}

interface ProtocolCookie {
  name: string
  domain: string
  path: string
  partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean }
}

export const writeCookies = async (
  session: Session,
  cookies: readonly ImportedCookie[]
): Promise<CookieWriteReport> => {
  const view = new WebContentsView({ webPreferences: { session, javascript: false } })
  try {
    await view.webContents.loadURL('about:blank')
    view.webContents.debugger.attach('1.3')
    const listed = (await view.webContents.debugger.sendCommand('Network.getAllCookies')) as {
      cookies?: ProtocolCookie[]
    }
    const present = new Set(
      (listed.cookies ?? []).map((cookie) =>
        [
          cookie.name,
          cookie.domain,
          cookie.path,
          cookie.partitionKey?.topLevelSite ?? '',
          cookie.partitionKey?.hasCrossSiteAncestor === true ? '1' : '0'
        ].join('\t')
      )
    )
    let imported = 0
    let alreadyPresent = 0
    let rejected = 0
    const reasons: string[] = []
    for (const cookie of cookies) {
      if (present.has(cookieIdentity(cookie))) {
        alreadyPresent += 1
        continue
      }
      try {
        const answer = (await view.webContents.debugger.sendCommand('Network.setCookie', cookie)) as {
          success?: boolean
        }
        if (answer.success === false) {
          rejected += 1
          reasons.push('refused')
        } else {
          imported += 1
          present.add(cookieIdentity(cookie))
        }
      } catch {
        // Chromium's text can echo the cookie it refused; only the fact of a refusal leaves this module.
        rejected += 1
        reasons.push('refused')
      }
    }
    try {
      await session.cookies.flushStore()
    } catch {
      // The in-memory write is already done; a flush failure shows up on restart, not now.
    }
    return { imported, alreadyPresent, rejected, reasons }
  } finally {
    if (view.webContents.debugger.isAttached()) view.webContents.debugger.detach()
    view.webContents.close()
  }
}

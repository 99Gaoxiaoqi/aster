/**
 * The site-trust IPC family: what can honestly be said about the connection a tab is on.
 *
 * Owns: `aster:site:trust` - one channel. The certificate and Chromium's verdict are read here and
 * turned into a value in `site-trust.ts`; the renderer draws it. `SiteTrust`'s `unknown` branch has no
 * `secure` field, so "we could not tell" cannot be rendered as a padlock without narrowing first.
 *
 * Why this field comes through the door: `managerOfTab` is the root's lookup by tab id - the tab may
 * belong to any window, so the caller cannot supply the manager itself.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { siteTrust, type CertificateFacts } from '../site-trust'
import { certificateTrustFailure } from '../certificate-runtime'
import type { BrowserManager } from '../browser-manager'

export interface SiteIpcDeps {
  /** The manager that owns a tab id, or null. */
  managerOfTab: (tabId: number) => BrowserManager | null
}

export function registerSiteIpc(deps: SiteIpcDeps): void {
handleIpc('aster:site:trust', ['shell'], async (_event, tabId: number) => {
  const manager = deps.managerOfTab(tabId)
  const info = manager?.getTab(tabId)
  if (!info) return siteTrust({ url: null, certificate: null, verification: null, checkedAt: Date.now() })
  const webContents = manager?.webContentsOf(tabId) ?? null
  let certificate: CertificateFacts | null = null
  let verification: string | null = null
  try {
    // The fork's API, not in this SDK's typings: cast narrowly and check for the function rather than
    // assuming it. Absent, every answer is 'unknown' - which site-trust is built to say out loud.
    const prober = webContents?.session as unknown as {
      getCertificateVerificationResult?: (url: string) => Promise<{
        verificationResult?: string
        certificate?: CertificateFacts
      }>
    }
    const chain = typeof prober.getCertificateVerificationResult === 'function'
      ? await prober.getCertificateVerificationResult(info.url)
      : null
    // A recorded certificate failure remains a non-OK fact even when Chromium continued after the
    // user's explicit one-time action. It can never become the secure verdict through that bypass.
    verification = certificateTrustFailure(webContents?.session, info.url) ?? chain?.verificationResult ?? null
    certificate = chain?.certificate ?? null
  } catch {
    // A failure to ask is not a failure to verify: both leave `verification` null, and site-trust says
    // "we do not know" rather than leaning either way.
  }
  return siteTrust({ url: info.url, certificate, verification, checkedAt: Date.now() })
})
}

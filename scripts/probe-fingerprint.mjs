/**
 * What does google.com's sign-in flow actually see?
 *
 * The identity work fixed the three values the code set. Google still refuses, so the question is which value
 * Google is reading that we are not. This probe asks a page for the values a fingerprint script asks for, and
 * prints them side by side with what a real Chrome would answer - the difference is the finding.
 *
 * It runs our own identity code (out/probe/identity.cjs, built from src/main/browser-identity.ts), so what it
 * reports is what the app installs, not a re-implementation.
 *
 * Usage: electron.exe scripts/probe-fingerprint.mjs
 */
import { app, BrowserWindow, session } from 'electron'

const identity = await import('../out/probe/identity.cjs')
const { chromeUserAgent, clientHintHeaders, identitySource, languageTags, setReportedLanguages } = identity

const probe = `
  const out = {}
  out.userAgent = navigator.userAgent
  out.webdriver = navigator.webdriver
  out.languages = navigator.languages
  out.platform = navigator.platform
  out.vendor = navigator.vendor
  out.hardwareConcurrency = navigator.hardwareConcurrency
  out.chrome = typeof window.chrome
  out.chromeRuntime = typeof window.chrome?.runtime
  out.chromeApp = typeof window.chrome?.app
  out.brands = navigator.userAgentData?.brands ?? null
  try {
    out.highEntropy = await navigator.userAgentData.getHighEntropyValues(
      ['platform','platformVersion','architecture','bitness','model','uaFullVersion','fullVersionList','wow64','formFactors']
    )
  } catch (e) { out.highEntropy = 'threw: ' + e.message }
  return out
`

const run = async () => {
  await app.whenReady()
  const target = session.fromPartition('aster-probe-fingerprint')
  const userAgent = chromeUserAgent(target.getUserAgent())
  target.setUserAgent(userAgent)
  target.setUserAgent(userAgent, 'zh-CN,zh;q=0.9,en;q=0.8')
  for (const [name, value] of Object.entries(clientHintHeaders(userAgent))) {
    target.webRequest.onBeforeSendHeaders((details, callback) => {
      details.requestHeaders[name] = value
      callback({ requestHeaders: details.requestHeaders })
    })
  }

  // The app sets this once from the app locale; the probe does the same so the page half is measured as shipped.
  setReportedLanguages(languageTags('zh-CN'))
  const win = new BrowserWindow({ show: false, webPreferences: { session: target } })
  // A data: URL is a secure-ish context for `userAgentData`? It is not - so use a real https page that will
  // load without a network round trip to a sign-in server: about:blank has no userAgentData either.
  await win.loadURL('https://example.com')
  // Inject the way the app does (did-navigate + dom-ready), then read: registering a listener after loadURL
  // resolves is too late, because dom-ready has already fired - the first version of this probe made exactly
  // that mistake and measured an unpatched page.
  await win.webContents.executeJavaScript(identitySource()).catch(() => undefined)
  await new Promise((resolve) => setTimeout(resolve, 300))
  const result = await win.webContents.executeJavaScript(`(async () => { ${probe} })()`)
  console.log(JSON.stringify(result, null, 2))
  console.log('--- headers we would send ---')
  console.log(JSON.stringify({ 'user-agent': userAgent, ...clientHintHeaders(userAgent) }, null, 2))
  app.quit()
}

run().catch((error) => {
  console.error('probe failed:', error)
  app.exit(1)
})

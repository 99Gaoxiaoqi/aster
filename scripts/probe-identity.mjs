/**
 * What does Aster actually look like to a server and to a page?
 *
 * Written because a sign-in page refused the browser and the three pieces the code set (UA, Accept-Language,
 * window.chrome.app) are not the whole fingerprint. This measures instead of guessing: it opens a hidden
 * window with the same session settings the app uses, loads an echo endpoint, and prints both halves - the
 * headers the server receives and the values the page can read.
 *
 * The second run is the important one: it is the check that the fix for "no Google Chrome brand, no
 * sec-ch-ua header" actually reaches a server. A unit test can only prove the strings are built.
 *
 * Usage:  node_modules/electron/dist/electron.exe scripts/probe-identity.mjs
 */
import { app, BrowserWindow, session } from 'electron'

const identity = await import('../out/probe/identity.cjs')
const { chromeUserAgent, acceptLanguages, clientHintHeaders, IDENTITY_SCRIPT } = identity

const echo = 'https://httpbin.org/headers'

const locale = process.env.PROBE_LOCALE || 'zh-CN'

app.whenReady().then(async () => {
  const ses = session.fromPartition('probe-identity', { cache: false })

  const base = app.userAgentFallback
  const userAgent = chromeUserAgent(base)
  const hints = clientHintHeaders(userAgent)
  ses.setUserAgent(userAgent)
  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const headers = { ...details.requestHeaders }
    headers['Accept-Language'] = acceptLanguages(locale)
    for (const [name, value] of Object.entries(hints)) headers[name] = value
    callback({ requestHeaders: headers })
  })

  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { session: ses } })
  // Same two moments the app uses, for the same reason: did-navigate is early enough for chrome.app and too
  // early for navigator.userAgentData, dom-ready is the first point where the navigator is populated.
  const inject = () => win.webContents.executeJavaScript(IDENTITY_SCRIPT, true)
  win.webContents.on('did-navigate', () => void inject())
  win.webContents.on('dom-ready', () => void inject())

  const report = { locale, base, userAgent, hints, headers: null, page: null, error: null }
  try {
    await win.loadURL(echo)
    report.headers = await win.webContents.executeJavaScript('document.body.innerText')
    report.page = await win.webContents.executeJavaScript(`(() => ({
      ua: navigator.userAgent,
      languages: navigator.languages,
      brands: navigator.userAgentData ? navigator.userAgentData.brands : null,
      platform: navigator.userAgentData ? navigator.userAgentData.platform : null,
      hasChromeApp: !!(window.chrome && window.chrome.app),
      webdriver: navigator.webdriver
    }))()`)
  } catch (error) {
    report.error = String(error)
  }

  console.log(JSON.stringify(report, null, 2))
  app.exit(0)
})

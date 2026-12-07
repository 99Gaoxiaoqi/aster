/**
 * What does the fork's binary report, with none of our patches applied?
 *
 * Our JS laundering gets the values right and Google still refuses. The pinned Electron fork moves the same facts
 * into C++, where the UA, `Sec-CH-UA` and `navigator.userAgentData` are generated together by Chromium rather
 * than by three pieces of script that agree by construction.
 *
 * This measures the difference instead of arguing about it: the same page reads the same values, on this
 * binary and on ours. No patches, no overrides - whatever comes back is what the engine says by itself.
 *
 * Usage: <that dist>\electron.exe scripts/probe-native.mjs
 */
import { app, BrowserWindow, session } from 'electron'

const probe = `
  (async () => {
    const out = {
      userAgent: navigator.userAgent,
      languages: navigator.languages,
      chromeApp: typeof window.chrome?.app,
      csi: typeof window.chrome?.csi,
      loadTimes: typeof window.chrome?.loadTimes,
      brands: navigator.userAgentData?.brands ?? null
    }
    try {
      out.highEntropy = await navigator.userAgentData.getHighEntropyValues(['fullVersionList', 'uaFullVersion', 'platform'])
    } catch (error) {
      out.highEntropy = 'threw: ' + error.message
    }
    return out
  })()
`

const run = async () => {
  await app.whenReady()
  const target = session.fromPartition('aster-probe-native')
  const win = new BrowserWindow({ show: false, webPreferences: { session: target } })
  // The URL is the caller's: pointed at a page the app already has open, this measures the app's own window.
  await win.loadURL(process.env.ELECTRON_PROBE_URL ?? 'https://example.com')
  const result = await win.webContents.executeJavaScript(probe)

  // And what the server is told, which is the half a page cannot read.
  const seen = await win.webContents.executeJavaScript(`
    fetch('https://httpbin.org/headers').then((r) => r.json()).then((j) => j.headers).catch((e) => String(e))
  `)
  console.log(
    JSON.stringify(
      {
        runtime: {
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          vendorVersion: process.versions.kaze ?? null
        },
        page: result,
        server: seen
      },
      null,
      2
    )
  )
  app.quit()
}

run().catch((error) => {
  console.error('probe failed:', error)
  app.exit(1)
})

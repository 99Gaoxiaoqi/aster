/**
 * The frame-level Chrome identity preload.
 *
 * Registered once per browsing session with `type: 'frame'`, so it runs before any document in the
 * main frame and every subframe, before the page's own scripts. It writes into the page's main world
 * through `contextBridge.executeInMainWorld` rather than exposing a bridge object in the isolated world.
 */
import {
  CHROME_IDENTITY_LANGUAGES_ARG,
  chromeIdentityLanguagesFromArgv
} from '../shared/chrome-identity'
import { installChromeIdentityInPage, type ChromeIdentityBridge } from './page-chrome-identity'

interface ElectronForIdentity {
  readonly contextBridge?: ChromeIdentityBridge
}

const electronForIdentity = (): ElectronForIdentity | null => {
  try {
    return require('electron') as ElectronForIdentity
  } catch {
    return null
  }
}

const argv = Array.isArray(process.argv) ? process.argv : []
const languagesArg = argv.find((arg) => arg.startsWith(CHROME_IDENTITY_LANGUAGES_ARG))
const languages = chromeIdentityLanguagesFromArgv(languagesArg === undefined ? [] : [languagesArg])
const bridge = electronForIdentity()?.contextBridge
if (bridge?.executeInMainWorld !== undefined) {
  try {
    bridge.executeInMainWorld({
      func: installChromeIdentityInPage,
      args: [{ languages }]
    })
  } catch {
    // A frame that cannot reach the main world simply keeps the engine's own values.
  }
}

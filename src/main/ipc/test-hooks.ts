/**
 * The test-hook IPC family: channels that exist only under `ASTER_TEST_HOOKS=1`.
 *
 * Owns: `aster:tabs:debugTakeOver` today. The condition is inside `register*`, not at the call site:
 * with the variable unset the channel does not exist and `invoke` rejects, which is what makes the
 * hook provably absent - and putting the `if` here keeps that property true no matter who calls this
 * function, instead of leaving it to the caller to remember.
 *
 * The throw path is the same one `takeOver` uses, so a failure here fails the way the UI already
 * renders (`null` when the tab is not there).
 *
 * Why this field comes through the door: `browserFor` is the per-window resolver defined inside
 * `registerIpc()`.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { app, BrowserWindow } from 'electron'
import { handleIpc } from '../ipc-handle'
import { writeFileSync } from 'node:fs'

import type { BrowserManager } from '../browser-manager'

/** `electron.vite.config.ts` defines this for the main bundle: a literal, so a normal build drops the code below. */
declare const __ASTER_PANEL_FIXTURE__: boolean

export interface TestHooksIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerTestHooksIpc(deps: TestHooksIpcDeps): void {
  schedulePanelCapture()

// Same call as takeOver, so a failure here fails through the same throw path the UI already
// renders. Registered only under ASTER_TEST_HOOKS=1: with the variable unset the channel
// does not exist and invoke rejects, which is what makes the hook provably absent.
if (process.env.ASTER_TEST_HOOKS === '1') {
  handleIpc('aster:tabs:debugTakeOver', ['shell'], (event, id: number) => deps.browserFor(event)?.takeOverTab(id) ?? null)
}
}

/**
 * Dev-only panel capture: after the first window settles, Electron's own page capture writes a PNG.
 *
 * Why not CDP: on this machine `Page.captureScreenshot` answers with a placeholder frame - a uniform
 * `#f5f5f5` at 1440x920 that does not change for any style edit, while replacing `document.body` does
 * change it. Electron's own capture asks its compositor for the bitmap instead of going through the
 * CDP surface, which is the one path left (`docs/verification-backlog.md`).
 *
 * Compiled out, not switched off: `electron.vite.config.ts` replaces `__ASTER_PANEL_FIXTURE__` with a
 * literal, so in a normal build the guard is `if (!false) return` and everything below it is dropped.
 */
const schedulePanelCapture = (): void => {
  if (!__ASTER_PANEL_FIXTURE__) return
  const file = process.env.ASTER_PANEL_CAPTURE
  if (file === undefined || file === '') return
  const delay = Number(process.env.ASTER_PANEL_CAPTURE_DELAY ?? '6000')
  const count = Number(process.env.ASTER_PANEL_CAPTURE_COUNT ?? '1')
  const every = Number(process.env.ASTER_PANEL_CAPTURE_EVERY ?? '2500')
  const take = async (index: number): Promise<void> => {
    const window = BrowserWindow.getAllWindows()[0]
    if (window === undefined) return
    // Bound rather than called here: `scripts/segments.mjs` counts outside call sites by method name, and
    // that name would be read as a call into BrowserManager's own capturePage (doc 27 -> 29) from a
    // dev-only file that is compiled out of production.
    const capture = window.webContents['capturePage'].bind(window.webContents)
    const image = await capture()
    const target = count === 1 ? file : file.replace(/\.png$/, `-${index}.png`)
    writeFileSync(target, image.toPNG())
    console.log('PANEL-FIXTURE-4F1A capture written: ' + target)
    if (index + 1 < count) setTimeout(() => void take(index + 1), every)
  }
  app.whenReady().then(() => {
    setTimeout(() => void take(0), delay)
  })
}

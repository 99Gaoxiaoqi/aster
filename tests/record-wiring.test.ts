/**
 * @kind regression
 *
 * Where page capture is switched on, and where it must stay off. The behaviour needs a window - a real
 * click, a real isolated world - so these are checks on the call sites, the same shape as
 * `browser-wiring.test.ts`: the alternative is no check at all until somebody opens a window.
 *
 * The three things that would each make a recording lie about what the person did:
 *
 *   - the script is installed into a private tab (a skill file keeps a private page's url);
 *   - the script is only installed on the *next* navigation, so the page being looked at is not captured;
 *   - a private window can open a recording that captures nothing and still reports success.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const source = (file: string): string => readFileSync(path.join(REPO_ROOT, file), 'utf8')

test('turning capture on installs into the pages that are already open', () => {
  const manager = source('src/main/browser-manager.ts')
  const method = manager.slice(manager.indexOf('setRecordingCapture(on: boolean)'))
  const body = method.slice(0, method.indexOf('\n  }'))
  assert.ok(body.includes('this.recordingCapture = on'), 'the flag is what the navigation path reads')
  assert.ok(body.includes('this.installRecordingCapture(record)'), 'an already-open page has to be captured too')
  assert.ok(body.includes('if (!on) return'), 'turning it off installs nothing')
})

test('a private tab never gets the capture script', () => {
  const manager = source('src/main/browser-manager.ts')
  const method = manager.slice(manager.indexOf('private installRecordingCapture('))
  const body = method.slice(0, method.indexOf('\n  }'))
  assert.ok(body.includes('record.private'), 'the private check has to come before the injection')
  assert.ok(body.indexOf('record.private') < body.indexOf('executeJavaScriptInIsolatedWorld'), 'check first, inject second')
  assert.ok(body.includes('/^https?:/i'), 'internal pages are not recorded either')
})

test('every navigation while recording installs into that page', () => {
  const manager = source('src/main/browser-manager.ts')
  const at = manager.indexOf('this.recordingSink?.(url)')
  assert.ok(at > 0, 'the navigation sink moved; update this check')
  const after = manager.slice(at, at + 400)
  assert.ok(after.includes('this.installRecordingCapture(record)'), 'a page loaded mid-recording has to be captured too')
})

test('a private window cannot open a recording', () => {
  const index = source('src/main/index.ts')
  const at = index.indexOf("ipcMain.handle('aster:skills:record'")
  assert.ok(at > 0, 'the record handler moved; update this check')
  const body = index.slice(at, index.indexOf('\n  })', at))
  assert.ok(body.includes("context.kind !== 'regular'"), 'the window kind decides, not a second flag')
  assert.ok(body.indexOf("context.kind !== 'regular'") < body.indexOf("handle(recording ? 'stop' : 'start')"), 'refuse before starting')
})

test('page steps and navigation steps reach the same session', () => {
  const index = source('src/main/index.ts')
  const at = index.indexOf('ipcMain.on(RECORD_STEP_CHANNEL')
  assert.ok(at > 0, 'the step listener moved; update this check')
  const body = index.slice(at, index.indexOf('\n  })', at))
  assert.ok(body.includes('recorder?.push('), 'a page step goes through the one recorder, so the file format has one author')
})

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
  assert.ok(after.includes('this.installRecordingCapture(record, url)'), 'a page loaded mid-recording has to be captured too')
})

/**
 * Aster_test clicked, filled and checked in a real window three times and got nothing but `go` steps. The
 * install ran on `did-navigate` only, which is early enough for the isolated world to still belong to the
 * document being replaced - the script then leaves with that document and the new page has no listener.
 *
 * `injectIdentity` in this same file is registered on both events for exactly this reason, and the capture
 * script refuses a second run of itself, so installing twice costs nothing.
 */
test('the capture script is installed again once the new document exists', () => {
  const manager = source('src/main/browser-manager.ts')
  // Line-based on purpose: the checked-in file is CRLF, and a multi-line needle would fail on that alone.
  const at = manager.indexOf('this.installRecordingCapture(record, wc.getURL())')
  assert.ok(at > 0, 'dom-ready is where a script for the new document can land')
  // The back-window used to be `slice(Math.max(0, at - 200), at)`, which clamps instead of failing: once the
  // anchor drifts into the first 200 characters, the start silently becomes the top of the file, the window
  // grows, and the assertion below passes for a reason it never checked. A paragraph boundary cannot clamp —
  // if there is no blank line above the anchor, the search returns -1 and that is a failure, not a wider window.
  //
  // Both line endings are searched for: the checked-in file is CRLF (see the note above), so a bare '\n\n'
  // never occurs in it — the first version of this check failed on exactly that, which is why the needle here
  // is a pair, not a policy.
  const crlfBlank = manager.lastIndexOf('\r\n\r\n', at)
  const lfBlank = manager.lastIndexOf('\n\n', at)
  const blankAt = Math.max(crlfBlank, lfBlank)
  assert.ok(
    blankAt >= 0,
    'no blank line above the dom-ready install: the paragraph this reads cannot be bounded (it used to clamp to the file top instead)'
  )
  const paragraphStart = blankAt + (blankAt === crlfBlank ? 4 : 2)
  const paragraph = manager.slice(paragraphStart, at)
  assert.ok(paragraph.trim().length > 0, 'the paragraph above the install is empty, so this reads nothing')
  assert.ok(
    paragraph.includes("wc.on('dom-ready'"),
    'the second install has to hang off dom-ready, not off the same navigation event'
  )
  const method = manager.slice(manager.indexOf('private installRecordingCapture('))
  const body = method.slice(0, method.indexOf('\n  }'))
  assert.ok(
    body.includes('navigatedTo ?? record.url'),
    'the install has to judge the url the page is on now, not the one the record held before the navigation'
  )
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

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

import { codeOnly } from './support/source-window.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
/**
 * Read as code, not as text: a commented-out call carries the same characters, and every assertion in this
 * file is of the form "this call is at this site". The stripper is shared - see `tests/support/source-window.ts`.
 */
const source = (file: string): string => codeOnly(readFileSync(path.join(REPO_ROOT, file), 'utf8'))
/**
 * The two files that can hold these handlers: the composition root, and the skills IPC family it was
 * extracted into. A check that knew only about `index.ts` fails the moment a family moves - which is what
 * happened here, and it fails loudly instead of quietly asserting nothing.
 */
const mainFiles = (): string[] => [source('src/main/index.ts'), source('src/main/ipc/skills.ts')]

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
  // anchor drifts into the first 200 characters the start silently becomes the top of the file, the window
  // grows, and the assertion passes for a reason it never checked.
  //
  // A paragraph-sized window fails that too, in the other direction: the paragraph above this call is ~4800
  // characters and holds several other `wc.on('dom-ready'` registrations, so moving THIS install to
  // `did-navigate` — the exact regression this test exists for — would still satisfy a paragraph-wide search.
  // What the test claims is not "a dom-ready registration is somewhere above" but "the install hangs off
  // the nearest registration, and that registration is dom-ready". So read the nearest one, not the region.
  const near = manager.lastIndexOf('wc.on(', at)
  assert.ok(near >= 0, 'no registration above the install, so this reads nothing')
  assert.match(
    manager.slice(near, near + 40),
    /^wc\.on\('dom-ready'/,
    'the capture install hangs off the nearest registration, and that has to be dom-ready'
  )
  const method = manager.slice(manager.indexOf('private installRecordingCapture('))
  const body = method.slice(0, method.indexOf('\n  }'))
  assert.ok(
    body.includes('navigatedTo ?? record.url'),
    'the install has to judge the url the page is on now, not the one the record held before the navigation'
  )
})

test('a private window cannot open a recording', () => {
  const text = mainFiles().find((file) => file.includes("ipcMain.handle('aster:skills:record'")) ?? ''
  const at = text.indexOf("ipcMain.handle('aster:skills:record'")
  assert.ok(at > 0, 'the record handler moved; update this check')
  const body = text.slice(at, text.indexOf('\n  })', at))
  assert.ok(body.includes("context.kind !== 'regular'"), 'the window kind decides, not a second flag')
  assert.ok(body.indexOf("context.kind !== 'regular'") < body.indexOf("handle(recording ? 'stop' : 'start')"), 'refuse before starting')
})

test('page steps and navigation steps reach the same session', () => {
  const text = mainFiles().find((file) => file.includes('ipcMain.on(RECORD_STEP_CHANNEL')) ?? ''
  const at = text.indexOf('ipcMain.on(RECORD_STEP_CHANNEL')
  assert.ok(at > 0, 'the step listener moved; update this check')
  const body = text.slice(at, text.indexOf('\n  })', at))
  // The recorder is injected now (`deps.recorder()`), so the same call is spelled one layer out.
  assert.ok(/recorder\(\)\?\.push\(/.test(body), 'a page step goes through the one recorder, so the file format has one author')
})

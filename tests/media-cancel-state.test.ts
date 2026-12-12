/**
 * @kind detection
 *
 * Which state a media run leaves on its row when it ends without finishing.
 *
 * There are two roads to that ending and only one of them is the person's: they clicked cancel, or the
 * app was quitting. `stopAll` puts every running id into the same `cancelled` set it uses for a click,
 * so the set cannot tell them apart - but a row that says "已取消" after a normal quit is claiming a
 * click nobody made, the same lie #112 removed from the Electron download path.
 *
 * What this cannot see: whether yt-dlp really ran, whether the kill reached it, or whether the row
 * write happened in time. `spawn` is a direct import here, so a real child would need a stub binary -
 * that is a different test, and pretending this one covers it is how a shape assertion gets trusted
 * for behaviour. What it does cover is the decision and the one call site that makes it.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { endStateOf } from '../src/main/media-manager.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const source = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8')

test("the person's cancel and the app quitting leave different states on the row", () => {
  assert.equal(endStateOf(false), 'cancelled', 'a cancel the person asked for is its own fact')
  assert.equal(endStateOf(true), 'interrupted', 'quitting is not somebody cancelling this download')
  // Spelled out: the two answers must differ, or every run that ends early reads the same way again.
  assert.notEqual(endStateOf(true), endStateOf(false))
})

test('the write in watchStream asks that function instead of carrying its own answer', () => {
  // A helper nobody calls passes its own test and fixes nothing (#77's lesson). The wiring is what
  // makes the sentence above true of the running browser, so it is asserted rather than assumed.
  const text = source('src/main/media-manager.ts')
  const at = text.indexOf('const asked = this.cancelled.delete(id)')
  assert.ok(at > 0, 'watchStream no longer asks whether the person cancelled')
  const branch = text.slice(at, at + 400)
  assert.match(branch, /state: endStateOf\(this\.stopped\)/, 'the row state is not decided by endStateOf')
  assert.doesNotMatch(branch, /state: 'interrupted'/, 'a literal state would make both endings read the same')
})

/**
 * @kind detection
 *
 * What an extension sees for each of the five states a row can hold.
 *
 * Chrome's `downloads` API has three states, so two of ours have to be folded into it - and the one
 * that matters is the person's own cancel: an extension that lists downloads should not be told a
 * clicked-cancel is a broken connection, and one that offers "download again" should see it as
 * possible. Neither half is visible from the type system (a wrong `canResume` still compiles), which
 * is why this is checked against the mapping rather than the file.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { chromeDownloadView } from '../src/main/download-chrome-view.js'
import { isInFolder, type DownloadRecord, type DownloadState } from '../src/main/download-store.js'

const row = (state: DownloadState, over: Partial<DownloadRecord> = {}): DownloadRecord => ({
  id: 'a',
  filename: 'file.zip',
  url: 'https://example.test/file.zip',
  receivedBytes: 10,
  totalBytes: 100,
  state,
  path: state === 'done' ? 'C:\\Users\\me\\file.zip' : '',
  startedAt: 1_700_000_000_000,
  ...over
})

test('the person\'s cancel reaches an extension as a resumable USER_CANCELED, not as a broken connection', () => {
  const cancelled = chromeDownloadView(row('cancelled'), 7)
  // Chrome has no `cancelled` state: it reports a user cancel as interrupted plus this error. Saying
  // `interrupted` with no error would make an extension's "something went wrong" path fire for a
  // download the person stopped on purpose.
  assert.equal(cancelled.state, 'interrupted')
  assert.equal(cancelled.error, 'USER_CANCELED')
  assert.equal(cancelled.canResume, true, 'a cancelled download can be fetched again')

  // A genuine interruption is still resumable, and carries no error of ours.
  const interrupted = chromeDownloadView(row('interrupted'), 8)
  assert.equal(interrupted.state, 'interrupted')
  assert.equal(interrupted.error, undefined)
  assert.equal(interrupted.canResume, true)
})

test('the other three states keep the shape they always had', () => {
  assert.equal(chromeDownloadView(row('running'), 1).state, 'in_progress')
  assert.equal(chromeDownloadView(row('running'), 1).canResume, false)

  const done = chromeDownloadView(row('done'), 2)
  assert.equal(done.state, 'complete')
  assert.equal(done.fileSize, done.bytesReceived, 'a finished download reports its size')
  assert.equal(done.exists, true)
  assert.equal(done.filename, 'C:\\Users\\me\\file.zip', 'a finished download reports the file it wrote')

  const failed = chromeDownloadView(row('failed'), 3)
  assert.equal(failed.state, 'interrupted', 'Chrome has no separate failure state')
  assert.equal(failed.error, undefined)
  assert.equal(failed.canResume, false)
})

test('a finished download whose file an extension removed still reports complete, but no longer exists', () => {
  const removed = chromeDownloadView(row('done', { removed: true }), 4)
  assert.equal(removed.state, 'complete')
  assert.equal(removed.exists, false, 'exists must reflect downloads.removeFile')
  assert.equal(removed.filename, 'C:\\Users\\me\\file.zip', 'the row keeps where the file was')
})

test('the Downloads containment check accepts files inside the folder and refuses the folder itself or a sibling', () => {
  assert.equal(isInFolder('C:\\Users\\me\\Downloads\\file.zip', 'C:\\Users\\me\\Downloads'), true)
  assert.equal(isInFolder('C:\\Users\\me\\Downloads\\sub\\file.zip', 'C:\\Users\\me\\Downloads'), true)
  assert.equal(isInFolder('C:\\Users\\me\\Downloads', 'C:\\Users\\me\\Downloads'), false)
  assert.equal(isInFolder('C:\\Users\\me\\Downloads-old\\file.zip', 'C:\\Users\\me\\Downloads'), false)
  assert.equal(isInFolder('C:\\Users\\me\\file.zip', 'C:\\Users\\me\\Downloads'), false)
})

/**
 * The media timeouts (#77), tested without waiting 30 seconds and without Electron.
 *
 * Two things have to hold, and they fail differently. The first is that a promise which never settles
 * ends as `timedOut` instead of hanging forever. The second is that both media cases actually use
 * that bound - a helper nobody calls would pass the first test and fix nothing.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { EXPECT_MAX_TIMEOUT_MS, settleWithin } from '../src/main/interaction/session'

const ROOT = process.env.ASTER_REPO_ROOT ?? path.join(__dirname, '..', '..')

test('a promise that never settles comes back as timedOut', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stuck = new Promise<string>(() => {})
  const pending = settleWithin(stuck, EXPECT_MAX_TIMEOUT_MS)
  t.mock.timers.tick(EXPECT_MAX_TIMEOUT_MS)
  const answer = await pending
  assert.equal(answer.timedOut, true)
  assert.equal(answer.value, undefined)
})

test('a promise that answers first is not reported as timed out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const answered = await settleWithin(Promise.resolve('done'), EXPECT_MAX_TIMEOUT_MS)
  assert.deepEqual(answered, { value: 'done', timedOut: false })
})

test('both media cases run under that bound, and neither claims to cancel', () => {
  const source = readFileSync(path.join(ROOT, 'src/main/agent-host.ts'), 'utf8')
  for (const method of ['mediaDownload', 'mediaRun']) {
    const at = source.indexOf('this.browser.' + method + '(')
    assert.ok(at > 0, method + ' call site not found')
    const before = source.slice(Math.max(0, at - 400), at)
    const after = source.slice(at, at + 600)
    assert.match(before, /settleWithin\(/, method + ' is not wrapped in settleWithin')
    assert.match(before + after, /EXPECT_MAX_TIMEOUT_MS/, method + ' does not use the shared bound')
  }
  assert.doesNotMatch(source, /已中止/)
  assert.match(source, /底层探测可能仍在跑/)
})
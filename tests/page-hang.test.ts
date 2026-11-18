/**
 * @kind detection
 *
 * The unresponsive-page dialog. The cases that matter are the ones nobody demonstrates: a stuck page that
 * keeps reporting (it must not re-open a dismissed dialog), a background page recovering while the dialog is
 * about the foreground one (it must not close it), and a click on "stop" after the page recovered (it must
 * say so rather than do nothing).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  HANG_GRACE_MS,
  applyHangEvent,
  chooseStop,
  chooseWait,
  dialogDue,
  hangDialog,
  initialHangState
} from '../src/main/page-hang.js'

const hang = (tabId = 7, at = 1_000) => applyHangEvent(initialHangState(), { type: 'unresponsive', tabId, at })

test('nothing is on screen until something hangs', () => {
  const state = initialHangState()
  assert.equal(state.phase, 'responsive')
  assert.equal(hangDialog(state), null)
  const stop = chooseStop(state)
  assert.deepEqual(stop, { stopped: false, reason: 'not-hanging' })
})

test('a hang opens the dialog after the grace period, not instantly', () => {
  const state = hang(7, 1_000)
  assert.equal(state.phase, 'hanging')
  assert.equal(dialogDue(state, 1_000), false, 'instantly: the user learns to dismiss without reading')
  assert.equal(dialogDue(state, 1_000 + HANG_GRACE_MS - 1), false)
  assert.equal(dialogDue(state, 1_000 + HANG_GRACE_MS), true)
  assert.equal(hangDialog(state)?.since, 1_000)
})

test('a page that keeps reporting does not restart its own clock', () => {
  // This is the nag case: Chromium re-sends `unresponsive` while the page stays stuck. If each report were a
  // new hang, the elapsed time would reset to zero and the dialog would keep coming back.
  const first = hang(7, 1_000)
  const again = applyHangEvent(first, { type: 'unresponsive', tabId: 7, at: 9_000 })
  assert.equal(again.since, 1_000, 'the clock measures the hang, not the last report')
  assert.equal(again.reports, 2, 'repeats are counted, so a stuck page is visible')
  assert.equal(dialogDue(again, 2_500), true, 'and the dialog does not fall back into the grace period')
})

test('choosing to wait is respected, and the page cannot reopen the dialog by reporting again', () => {
  const waiting = chooseWait(hang(7, 1_000))
  assert.equal(waiting.phase, 'waiting')
  assert.equal(hangDialog(waiting), null, 'the user answered this question')
  const nagged = applyHangEvent(waiting, { type: 'unresponsive', tabId: 7, at: 20_000 })
  assert.equal(nagged.phase, 'waiting', 'a page in trouble must not be able to reopen a dismissed dialog')
  assert.equal(hangDialog(nagged), null)
})

test('a recovery closes the dialog, and a later hang opens it again', () => {
  const recovered = applyHangEvent(hang(7, 1_000), { type: 'responsive', tabId: 7, at: 4_000 })
  assert.equal(recovered.phase, 'responsive')
  assert.equal(hangDialog(recovered), null)
  const hungAgain = applyHangEvent(recovered, { type: 'unresponsive', tabId: 7, at: 8_000 })
  assert.equal(hungAgain.phase, 'hanging')
  assert.equal(hungAgain.since, 8_000, 'a new hang is a new clock')
})

test('another tab recovering does not close this dialog', () => {
  // Background tabs recover all the time; the dialog belongs to one tab.
  const state = hang(7, 1_000)
  const other = applyHangEvent(state, { type: 'responsive', tabId: 9, at: 2_000 })
  assert.equal(other.phase, 'hanging')
  assert.equal(other.tabId, 7)
})

test('a second tab hanging takes the dialog over rather than being ignored', () => {
  const state = hang(7, 1_000)
  const second = applyHangEvent(state, { type: 'unresponsive', tabId: 9, at: 3_000 })
  assert.equal(second.tabId, 9)
  assert.equal(second.since, 3_000)
})

test('stop is refused with a reason once the page recovered', () => {
  // The click that looks like a bug: the page is fine. The caller renders the reason, so the button cannot
  // silently do nothing.
  const recovered = applyHangEvent(hang(7, 1_000), { type: 'responsive', tabId: 7, at: 2_000 })
  assert.deepEqual(chooseStop(recovered), { stopped: false, reason: 'already-recovered' })
})

test('stop while hanging names the tab it is about', () => {
  assert.deepEqual(chooseStop(hang(7, 1_000)), { stopped: true, tabId: 7 })
})

test('waiting still lets the user change their mind and stop it', () => {
  // "Wait" is not a commitment: the page may still be dead, and the stop path must remain available with the
  // tab it belongs to.
  const waiting = chooseWait(hang(7, 1_000))
  assert.deepEqual(chooseStop(waiting), { stopped: true, tabId: 7 })
})

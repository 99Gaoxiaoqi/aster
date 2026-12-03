import assert from 'node:assert/strict'
import test from 'node:test'

import { undoOrReport } from '../src/renderer/src/undo.js'

/**
 * @kind regression
 *
 * The undo toast used to call the store and ignore the answer. A refused restore (write failure,
 * snapshot expired) looked identical to a successful one because the toast dismissed itself. The
 * outcome now goes through one function, tested here: false and throw both report, true does not.
 */

test('a successful undo says nothing extra', async () => {
  let reports = 0
  await undoOrReport(async () => true, () => {
    reports += 1
  })
  assert.equal(reports, 0)
})

test('a refused undo reports once', async () => {
  let reports = 0
  await undoOrReport(async () => false, () => {
    reports += 1
  })
  assert.equal(reports, 1)
})

test('a thrown undo reports instead of vanishing', async () => {
  let reports = 0
  await undoOrReport(
    async () => {
      throw new Error('ipc broke')
    },
    () => {
      reports += 1
    }
  )
  assert.equal(reports, 1)
})

/**
 * @kind regression
 *
 * The skill habit's own arithmetic. Two failures would be silent and expensive: a daily 09:00 skill
 * firing at the wrong wall-clock hour after a daylight-saving change, and a habit firing once per day
 * the app was closed. Both are decided here, with `now` passed in so no test needs a fake clock.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  nextScheduleRun,
  NO_SCHEDULE,
  pickToSchedule,
  sanitizeSkillSchedule,
  scheduleClock,
  scheduleDueAt
} from '../src/shared/skill-schedule.js'

const at = (year: number, month: number, day: number, hour: number, minute = 0): number =>
  new Date(year, month - 1, day, hour, minute, 0, 0).getTime()

test('a daily habit ran this morning comes due tomorrow at the same wall-clock time', () => {
  const next = nextScheduleRun({ freq: 'daily', hour: 9, minute: 0 }, at(2026, 12, 7, 10))
  assert.equal(next, at(2026, 12, 8, 9))
})

test('a workday habit on a Friday evening comes due on Monday, not Saturday', () => {
  // 2026-12-11 is a Friday.
  const next = nextScheduleRun({ freq: 'weekdays', hour: 9, minute: 0 }, at(2026, 12, 11, 18))
  assert.equal(next, at(2026, 12, 14, 9))
})

test('a workday habit still fires on the same workday when its time has not passed', () => {
  const next = nextScheduleRun({ freq: 'weekdays', hour: 18, minute: 30 }, at(2026, 12, 9, 9))
  assert.equal(next, at(2026, 12, 9, 18, 30))
})

test('never run, the habit is anchored at the file time: this morning does not fire for a skill written at noon', () => {
  const state = { lastRunAt: null, since: at(2026, 12, 7, 12) }
  assert.equal(scheduleDueAt({ freq: 'daily', hour: 9, minute: 0 }, state, at(2026, 12, 7, 13)), false)
})

test('a missed occurrence is due, however many days were missed: the caller runs it once', () => {
  const state = { lastRunAt: at(2026, 12, 2, 9, 5), since: at(2026, 12, 1, 8) }
  assert.equal(scheduleDueAt({ freq: 'daily', hour: 9, minute: 0 }, state, at(2026, 12, 7, 12)), true)
})

test('before today’s time, a habit that ran yesterday is not due yet', () => {
  const state = { lastRunAt: at(2026, 12, 6, 9, 5), since: at(2026, 12, 1, 8) }
  assert.equal(scheduleDueAt({ freq: 'daily', hour: 9, minute: 0 }, state, at(2026, 12, 7, 8, 30)), false)
})

test('a schedule from IPC keeps only the two shapes and real clock values', () => {
  assert.deepEqual(sanitizeSkillSchedule({ freq: 'daily', hour: 9, minute: 0 }), { freq: 'daily', hour: 9, minute: 0 })
  assert.deepEqual(sanitizeSkillSchedule({ freq: 'weekdays', hour: 23, minute: 59 }), { freq: 'weekdays', hour: 23, minute: 59 })
  assert.equal(sanitizeSkillSchedule({ freq: 'hourly', hour: 9, minute: 0 }), undefined)
  assert.equal(sanitizeSkillSchedule({ freq: 'daily', hour: 24, minute: 0 }), undefined)
  assert.equal(sanitizeSkillSchedule({ freq: 'daily', hour: 9, minute: 60 }), undefined)
  assert.equal(sanitizeSkillSchedule({ freq: 'daily', hour: 9.5, minute: 0 }), undefined)
  assert.equal(sanitizeSkillSchedule('daily'), undefined)
})

test('the picker’s none is no schedule, and its numbers are clamped into a real clock', () => {
  assert.equal(pickToSchedule(NO_SCHEDULE), undefined)
  assert.deepEqual(pickToSchedule({ kind: 'daily', hour: 27, minute: 90 }), { freq: 'daily', hour: 23, minute: 59 })
  assert.deepEqual(pickToSchedule({ kind: 'weekdays', hour: -3, minute: 0 }), { freq: 'weekdays', hour: 0, minute: 0 })
  assert.equal(scheduleClock({ freq: 'daily', hour: 7, minute: 5 }), '07:05')
})

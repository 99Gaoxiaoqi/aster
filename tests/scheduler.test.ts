/**
 * @kind regression
 *
 * A scheduled task is only useful if "what happens to the runs nobody was there for" is decided
 * once, in code, and never re-decided by whoever wires the timer. The decision here is that a
 * missed run is not made up: the tests below pin both halves of it - one run per occurrence that
 * was actually witnessed, and a counted skip when the app was closed across several.
 *
 * Everything is driven by an explicit `now`, so these run without a timer, a window or a clock.
 * Dates are built with the local `Date` constructor, so the assertions hold in any time zone; a
 * comment says where that makes a test weaker than it looks (this machine has no DST, so the
 * daylight-saving cases are exercised for wall-clock consistency only).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  Scheduler,
  dueAt,
  nextOccurrenceAfter,
  occurrenceOnDay,
  occurrencesBetween,
  type ScheduleSpec
} from '../src/main/scheduler'

const NINE: ScheduleSpec = { kind: 'daily', at: { hour: 9, minute: 0 } }

/** Local instant, so the arithmetic in the test and in the module agree about "9 o'clock". */
const local = (year: number, month: number, day: number, hour = 9, minute = 0): number =>
  new Date(year, month, day, hour, minute, 0, 0).getTime()

test('three days with the app closed produce one skipped count, not three runs', () => {
  // Monday 09:00 was the last run; the app opens on Thursday at noon.
  const lastRunAt = local(2026, 2, 2)
  assert.equal(new Date(lastRunAt).getDay(), 1, 'fixture: 2026-03-02 must be a Monday')
  const thursdayNoon = local(2026, 2, 5, 12)

  const outcome = dueAt({ spec: NINE, lastRunAt, since: lastRunAt }, thursdayNoon)

  assert.equal(outcome.runAt, null, 'a missed run must not be made up')
  assert.equal(outcome.skipped, 3, 'Tuesday, Wednesday and Thursday at 09:00')
  const next = new Date(outcome.nextAt as number)
  assert.equal(next.getDay(), 5, 'next run is Friday')
  assert.equal(next.getHours(), 9, 'at the scheduled wall-clock time')
})

test('a tick that lands on the minute runs it, because someone was there for it', () => {
  const yesterday = local(2026, 2, 1)
  const mondayMorning = local(2026, 2, 2, 9, 1) // 2026-03-02 09:01, a minute past due
  const outcome = dueAt({ spec: NINE, lastRunAt: yesterday, since: yesterday }, mondayMorning)

  assert.equal(outcome.runAt, local(2026, 2, 2), 'the occurrence itself, not the tick time')
  assert.equal(outcome.skipped, 0)
})

test('a skip is reported once, not on every following tick', () => {
  let now = local(2026, 2, 5, 12)
  const scheduler = new Scheduler([{ id: 'task', spec: NINE }], () => now)
  scheduler.tick() // nothing pending: the schedule has just been created

  now = local(2026, 2, 6, 9, 0)
  assert.equal(scheduler.tick()[0].runAt, local(2026, 2, 6), 'the witnessed run')

  now = local(2026, 2, 9, 12)
  assert.equal(scheduler.tick()[0].skipped, 3)
  const second = scheduler.tick()
  assert.equal(second[0].skipped, 0, 'a skip recounted forever would never stop reporting')
  assert.equal(second[0].runAt, null)
})

test('a weekly schedule waits for its own weekday', () => {
  const monday: ScheduleSpec = { kind: 'weekly', weekday: 1, at: { hour: 9, minute: 0 } }
  const lastRunAt = local(2026, 2, 2) // Monday
  const thursday = local(2026, 2, 5, 12)
  const quiet = dueAt({ spec: monday, lastRunAt, since: lastRunAt }, thursday)
  assert.deepEqual([quiet.runAt, quiet.skipped], [null, 0], 'no Monday passed')
  assert.equal(new Date(quiet.nextAt as number).getDay(), 1, 'next Monday')

  const nextMondayNoon = local(2026, 2, 9, 12)
  const one = dueAt({ spec: monday, lastRunAt, since: lastRunAt }, nextMondayNoon)
  assert.equal(one.runAt, local(2026, 2, 9), 'the Monday it was waiting for')
})

test('a one-off runs once and then never again', () => {
  const at = local(2026, 2, 5, 17, 30)
  const once: ScheduleSpec = { kind: 'once', at }
  const startedAt = local(2026, 2, 5, 9)

  const before = dueAt({ spec: once, lastRunAt: null, since: startedAt }, startedAt)
  assert.deepEqual([before.runAt, before.nextAt], [null, at], 'not due yet, but scheduled')

  const due = dueAt({ spec: once, lastRunAt: null, since: startedAt }, at + 30_000)
  assert.equal(due.runAt, at, 'runs at its instant')

  const after = dueAt({ spec: once, lastRunAt: at, since: startedAt }, at + 3600_000)
  assert.deepEqual([after.runAt, after.nextAt], [null, null], 'a one-off has nothing after it')
})

test('a task never runs backwards to catch up from the beginning of time', () => {
  // lastRunAt is null and the schedule has just been created: the first run is the *next* nine
  // o'clock. Reading "never ran" as "ran at the epoch" would fire once for every day since 1970.
  const startedAt = local(2026, 2, 5, 12)
  const outcome = dueAt({ spec: NINE, lastRunAt: null, since: startedAt }, startedAt)
  assert.equal(outcome.runAt, null)
  assert.equal(outcome.skipped, 0)
  assert.equal(outcome.nextAt, local(2026, 2, 6), 'tomorrow at nine')
})

test('adding a day means the same wall-clock time, not 86 400 000 ms later', () => {
  // This machine's zone has no daylight saving, so this cannot fail the naive way here; it runs
  // anyway because in a zone that does, `+ 86400000` drifts by an hour twice a year and this is the
  // assertion that would catch it.
  let cursor = local(2025, 0, 1)
  for (let day = 0; day < 400; day += 1) {
    const next = nextOccurrenceAfter(NINE, cursor) as number
    const at = new Date(next)
    assert.equal(at.getHours(), 9, `occurrence ${day} kept its hour`)
    assert.equal(at.getMinutes(), 0, `occurrence ${day} kept its minute`)
    assert.ok(next > cursor, 'strictly after')
    cursor = next
  }
})

test('a year of missed daily runs is counted, and the count is bounded by the days', () => {
  const from = local(2026, 0, 1, 0, 0)
  const to = local(2026, 11, 31, 23, 0)
  const found = occurrencesBetween(NINE, from, to)
  assert.ok(found.length >= 364 && found.length <= 365, `expected a year of days, got ${found.length}`)
  assert.equal(new Date(found[0]).getHours(), 9)
})

test('the scheduler advances its own state, so the wiring only has to call tick', () => {
  let now = local(2026, 2, 5, 12)
  const scheduler = new Scheduler([{ id: 'open-news', spec: NINE }], () => now)

  const idle = scheduler.tick()
  assert.deepEqual(idle.map((row) => [row.id, row.runAt, row.skipped]), [['open-news', null, 0]])

  now = local(2026, 2, 6, 9, 0) // next morning, on the minute
  const fired = scheduler.tick()
  assert.equal(fired[0].runAt, local(2026, 2, 6))
  assert.equal(scheduler.state('open-news')?.lastRunAt, local(2026, 2, 6), 'state moved with the run')

  now = local(2026, 2, 9, 12) // three days later, app left running in between is not modelled here
  const missed = scheduler.tick()
  assert.equal(missed[0].runAt, null)
  assert.equal(missed[0].skipped, 3, '7th, 8th and 9th at nine')
  assert.equal(scheduler.state('open-news')?.lastRunAt, local(2026, 2, 9, 12), 'the skip is recorded, not repeated')
})

test('a task added later does not inherit the backlog of the schedule it shares', () => {
  let now = local(2026, 2, 5, 12)
  const scheduler = new Scheduler([], () => now)
  now = local(2026, 2, 9, 12)
  scheduler.set({ id: 'late', spec: NINE })
  const outcome = scheduler.tick()
  assert.deepEqual([outcome[0].runAt, outcome[0].skipped], [null, 0])
  assert.equal(outcome[0].nextAt, local(2026, 2, 10), 'runs tomorrow, not for the days it did not exist')
})

test('an impossible time of day is refused rather than silently wrapped', () => {
  assert.throws(() => occurrenceOnDay(Date.now(), { hour: 24, minute: 0 }), /hour must be 0-23/)
  assert.throws(() => occurrenceOnDay(Date.now(), { hour: 9, minute: 60 }), /minute must be 0-59/)
})

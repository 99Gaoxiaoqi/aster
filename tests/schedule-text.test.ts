/**
 * @kind regression
 *
 * The sentence box on the scheduled-tasks page. Two things are worth pinning here, and they are the
 * two that fail silently:
 *
 * - a sentence it does not understand must be **refused**, not defaulted. A typo that quietly became
 *   "daily at 00:00" fires a page load at midnight and the list would look correct.
 * - the weekday number must match what the scheduler acts on (`0` is Sunday). Off by one shifts every
 *   weekly task by a day, and the list still shows a sensible-looking time.
 *
 * The instant checks build dates through the local constructor, so they hold in any time zone.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { describeNext, parseScheduleText } from '../src/renderer/src/schedule-text'
import { en, zhCN } from '../src/renderer/src/messages'
import { nextOccurrenceAfter } from '../src/main/scheduler'

test('每天 at a time a person would type', () => {
  for (const text of ['每天 9:00', '每天9:00', '每天 09:00', '每天 9点', '每天 9点30', '每天 9：30', '  每天 9:00  ']) {
    const parsed = parseScheduleText(text)
    assert.equal(parsed.ok, true, `${text} should parse`)
    if (!parsed.ok) continue
    assert.deepEqual(parsed.spec, { kind: 'daily', at: { hour: 9, minute: text.includes('30') ? 30 : 0 } })
  }
})

test('每周 uses the same numbering the scheduler acts on', () => {
  const monday = parseScheduleText('每周一 9:00')
  assert.equal(monday.ok, true)
  if (monday.ok) assert.deepEqual(monday.spec, { kind: 'weekly', weekday: 1, at: { hour: 9, minute: 0 } })

  // Sunday has two spellings; both must land on 0, because getDay() reports 0 and scheduler.ts uses it.
  for (const text of ['每周日 9:00', '每周天 9:00']) {
    const sunday = parseScheduleText(text)
    assert.equal(sunday.ok, true)
    if (sunday.ok) assert.deepEqual(sunday.spec, { kind: 'weekly', weekday: 0, at: { hour: 9, minute: 0 } })
  }

  const saturday = parseScheduleText('每周六 18:30')
  if (saturday.ok) assert.deepEqual(saturday.spec, { kind: 'weekly', weekday: 6, at: { hour: 18, minute: 30 } })
})

test('一次 resolves to a local instant, not a UTC one', () => {
  const parsed = parseScheduleText('一次 2026-12-01 09:00')
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.spec.kind, 'once')
  const at = new Date((parsed.spec as { at: number }).at)
  assert.equal(at.getFullYear(), 2026)
  assert.equal(at.getMonth(), 11)
  assert.equal(at.getDate(), 1)
  assert.equal(at.getHours(), 9, 'a UTC constant would show a different local hour')
  assert.equal(at.getMinutes(), 0)
})

test('a sentence it cannot read is refused and says which part was wrong', () => {
  assert.deepEqual(parseScheduleText('每天 25:00'), { ok: false, reason: 'schedule.badDaily' })
  assert.deepEqual(parseScheduleText('每天 9:70'), { ok: false, reason: 'schedule.badDaily' })
  assert.deepEqual(parseScheduleText('每天'), { ok: false, reason: 'schedule.badDaily' })
  assert.deepEqual(parseScheduleText('每周八 9:00'), { ok: false, reason: 'schedule.badWeekly' })
  assert.deepEqual(parseScheduleText('每周一 24:00'), { ok: false, reason: 'schedule.badWeekly' })
  // A date that does not exist must not roll over into the next month: 2 月 30 日 is not 3 月 2 日.
  assert.deepEqual(parseScheduleText('一次 2026-02-30 09:00'), { ok: false, reason: 'schedule.badOnce' })
  assert.deepEqual(parseScheduleText('明天 9:00'), { ok: false, reason: 'schedule.badOnce' })
  assert.deepEqual(parseScheduleText('* * * * *'), { ok: false, reason: 'schedule.badOnce' })
})

test('the next run reads as today, tomorrow, or a weekday', () => {
  const now = new Date(2026, 2, 5, 8, 0).getTime() // Thursday 08:00
  const at = (year: number, month: number, day: number, hour: number, minute = 0): number =>
    new Date(year, month, day, hour, minute).getTime()

  assert.deepEqual(describeNext(at(2026, 2, 5, 9), now), { key: 'schedule.nextToday', params: { time: '9:00' } })
  assert.deepEqual(describeNext(at(2026, 2, 6, 9), now), { key: 'schedule.nextTomorrow', params: { time: '9:00' } })
  assert.deepEqual(describeNext(at(2026, 2, 9, 9, 5), now), {
    key: 'schedule.nextWeekday',
    params: { day: 1, time: '9:05' }
  })
  assert.deepEqual(describeNext(null, now), { key: 'schedule.nextNever' })
})

test('every spec this parser produces is one the scheduler actually acts on', () => {
  // The renderer cannot import src/main (tsconfig.web.json forbids it), so the spec type in
  // schedule-text.ts is a structural mirror. This is the check that keeps the mirror honest: the
  // spec goes into the main process's own next-occurrence function, and the answer is compared
  // against the sentence the person typed. A renamed field would read `undefined` there and the
  // wall-clock assertion below would fail - which is the failure a shared type would have caught at
  // compile time and that nothing else catches at runtime.
  const now = new Date(2026, 2, 5, 8, 0).getTime() // Thursday 08:00

  for (const hour of [0, 9, 23]) {
    const parsed = parseScheduleText(`每天 ${hour}:00`)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) continue
    const next = nextOccurrenceAfter(parsed.spec, now)
    assert.ok(next !== null, 'a daily schedule always has a next run')
    const at = new Date(next as number)
    assert.equal(at.getHours(), hour, 'the scheduler read the hour from the field this parser filled')
    assert.equal(at.getMinutes(), 0)
  }

  for (const [name, weekday] of [['日', 0], ['一', 1], ['六', 6]] as const) {
    const parsed = parseScheduleText(`每周${name} 9:00`)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) continue
    const next = nextOccurrenceAfter(parsed.spec, now)
    assert.ok(next !== null)
    assert.equal(new Date(next as number).getDay(), weekday, 'the scheduler and the parser agree on numbering')
    assert.equal(new Date(next as number).getHours(), 9)
  }

  const once = parseScheduleText('一次 2026-12-01 09:00')
  assert.equal(once.ok, true)
  if (once.ok) {
    assert.equal(nextOccurrenceAfter(once.spec, now), (once.spec as { at: number }).at)
  }
})

test('every example the placeholder shows actually parses, in both languages', () => {
  // The invariant behind this one: the box must not advertise syntax the parser rejects. An English
  // reader is shown "Every day at 9:00"; if that sentence fails, the interface is lying and the only
  // way to find out is to try it, at which point the feature looks broken rather than the example.
  //
  // The samples are taken from the catalogue itself rather than copied here, so changing the
  // placeholder without teaching the parser fails this test instead of the person.
  for (const catalog of [zhCN, en]) {
    const hint = catalog['schedule.hint'] ?? ''
    assert.ok(hint.length > 0, 'the hint exists')
    const samples = hint.split('/').map((part) => part.trim()).filter((part) => part.length > 0)
    assert.ok(samples.length >= 3, `expected three examples in "${hint}"`)
    for (const sample of samples) {
      const parsed = parseScheduleText(sample)
      assert.equal(parsed.ok, true, `the placeholder advertises "${sample}" but the parser refuses it`)
    }
  }
})

test('the English sentences land on the same specs as the Chinese ones', () => {
  const pairs: Array<[string, string]> = [
    ['每天 9:00', 'every day at 9:00'],
    ['每天 9:00', 'daily 9:00'],
    ['每周一 9:00', 'Every Monday at 9:00'],
    ['每周六 18:30', 'every saturday 18:30'],
    ['一次 2026-12-01 09:00', 'once on 2026-12-01 at 09:00']
  ]
  for (const [chinese, english] of pairs) {
    const left = parseScheduleText(chinese)
    const right = parseScheduleText(english)
    assert.equal(left.ok, true, chinese)
    assert.equal(right.ok, true, english)
    if (left.ok && right.ok) assert.deepEqual(right.spec, left.spec, `${english} should equal ${chinese}`)
  }
})
/**
 * @kind regression
 *
 * The catalogue gate only sees keys written as a literal `t('…')`. The two panels added for the
 * skill recorder and the scheduled-tasks page build keys from values - `controlsFor()` and
 * `describeNext()` return them - which that gate is blind to **by design**. A typo in one of those
 * keys would therefore reach the screen as `⟦missing:schedule.nextTomorow⟧` with every test green.
 *
 * So each module publishes the set of keys it can produce, and this walks that set against both
 * catalogues. It is the same move as the main process's `AWAITING_WIRING`: make the obligation a
 * list that something counts, instead of a rule that everyone remembers.
 *
 * The checker is exercised on a synthetic list first. Without that, a checker whose lookup silently
 * stopped working would report every key as present and the suite would stay green while the screen
 * filled with markers - the failure this test exists to prevent.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { en, zhCN } from '../src/renderer/src/messages'
import { SCHEDULE_KEYS } from '../src/renderer/src/schedule-text'
import { SKILL_KEYS } from '../src/renderer/src/skill-recording'

type Catalog = Record<string, string>

/** Keys missing from either catalogue, or blank in one of them. */
export const missingKeys = (keys: readonly string[], zh: Catalog, other: Catalog): string[] =>
  keys.filter((key) => {
    const chinese = zh[key]
    const english = other[key]
    return typeof chinese !== 'string' || chinese.trim() === ''
      || typeof english !== 'string' || english.trim() === ''
  })

/** The `{placeholders}` in a translation, sorted, so two languages can be compared. */
const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? '').sort()

test('the checker can report a missing key', () => {
  const zh: Catalog = { 'a.one': '有' }
  const other: Catalog = { 'a.one': 'has' }
  assert.deepEqual(missingKeys(['a.one'], zh, other), [])
  assert.deepEqual(missingKeys(['a.one', 'a.two'], zh, other), ['a.two'])
  // Blank in one language counts as missing, because a blank string renders as nothing at all.
  assert.deepEqual(missingKeys(['a.one'], zh, { 'a.one': '   ' }), ['a.one'])
})

test('every key the two panels can produce exists in both catalogues', () => {
  const keys = [...SKILL_KEYS, ...SCHEDULE_KEYS]
  // Control: an empty list would make the next assertion vacuous.
  assert.ok(keys.length >= 40, `expected both lists, got ${keys.length}`)
  assert.deepEqual(missingKeys(keys, zhCN, en), [])
})

test('the two languages of one key agree about its placeholders', () => {
  const keys = [...SKILL_KEYS, ...SCHEDULE_KEYS]
  for (const key of keys) {
    const chinese = zhCN[key] ?? ''
    const english = en[key] ?? ''
    assert.deepEqual(placeholders(english), placeholders(chinese), `${key} disagrees about its placeholders`)
  }
})

test('a weekday is named by the catalogue, not baked into the renderer', () => {
  // The panels pass a day number and the catalogue supplies the word, so an English UI does not show
  // `周1`. Every number 0-6 has a name in both languages, or one of them falls back to `{day}`.
  for (let day = 0; day <= 6; day += 1) {
    for (const catalog of [zhCN, en]) {
      const name = catalog[`schedule.day${day}`]
      assert.equal(typeof name, 'string')
      assert.ok((name ?? '').trim().length > 0)
    }
  }
  assert.notEqual(zhCN['schedule.day1'], en['schedule.day1'])
})

/**
 * @kind detection
 *
 * The scheduled-tasks list is real: it persists, it computes the next run on read, and it refuses a spec it
 * cannot honour.
 *
 * The view used to read `window.aster.scheduled`, which nothing exposed, so the settings page said "read failed"
 * forever. The store below is the other half: a file in user data and the scheduler's own `nextOccurrenceAfter`
 * for the timing, so the page cannot disagree with the module the timing tests already pin.
 *
 * What this does not cover: nothing runs a task on a timer yet. That is a separate executor decision; the page
 * answers "what is scheduled and when", which is what it claims to answer.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ScheduledStore, sanitizeSpec } from '../src/main/scheduled-store.js'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime()

const withStore = (run: (store: ScheduledStore, file: string) => void): void => {
  const directory = mkdtempSync(join(tmpdir(), 'aster-scheduled-'))
  const file = join(directory, 'scheduled.json')
  try {
    run(new ScheduledStore(file, () => NOW), file)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('a daily task lists the next occurrence, and the next is computed on read rather than stored', () => {
  withStore((store, file) => {
    const added = store.add({ kind: 'daily', at: { hour: 9, minute: 0 } })
    assert.ok(added !== null)
    const tomorrow = new Date(2026, 11, 3, 9, 0, 0).getTime()
    assert.equal(added.nextAt, tomorrow)
    assert.equal(store.list()[0]?.nextAt, tomorrow, 'the row agrees with the add answer')

    const reloaded = new ScheduledStore(file, () => NOW + DAY)
    assert.equal(
      reloaded.list()[0]?.nextAt,
      new Date(2026, 11, 4, 9, 0, 0).getTime(),
      'a stored next time would still say tomorrow; the file must not carry one'
    )
  })
})

test('an enabled flag is stored, and a disabled task still says when it would run', () => {
  withStore((store, file) => {
    const added = store.add({ kind: 'weekly', weekday: 3, at: { hour: 8, minute: 30 } })
    assert.ok(added !== null)
    assert.equal(store.setEnabled(added.id, false), true)
    assert.equal(store.list()[0]?.enabled, false)
    assert.notEqual(store.list()[0]?.nextAt, null)

    const reloaded = new ScheduledStore(file, () => NOW)
    assert.equal(reloaded.list()[0]?.enabled, false)
    assert.equal(reloaded.setEnabled(added.id, false), false, 'setting the value it already has is not a write')
  })
})

test('removing a task removes it from the file', () => {
  withStore((store, file) => {
    const added = store.add({ kind: 'once', at: NOW + DAY })
    assert.ok(added !== null)
    assert.equal(store.remove(added.id), true)
    assert.equal(store.remove(added.id), false)
    assert.deepEqual(store.list(), [])
    assert.deepEqual(new ScheduledStore(file, () => NOW).list(), [])
  })
})

test('a spec the scheduler cannot honour is refused instead of stored', () => {
  assert.equal(sanitizeSpec({ kind: 'daily', at: { hour: 25, minute: 0 } }), null)
  assert.equal(sanitizeSpec({ kind: 'daily', at: { hour: 9, minute: 60 } }), null)
  assert.equal(sanitizeSpec({ kind: 'weekly', weekday: 7, at: { hour: 9, minute: 0 } }), null)
  assert.equal(sanitizeSpec({ kind: 'once', at: Number.NaN }), null)
  assert.equal(sanitizeSpec({ kind: 'hourly', at: 0 }), null)
  withStore((store) => {
    assert.equal(store.add({ kind: 'daily', at: { hour: -1, minute: 0 } }), null)
    assert.deepEqual(store.list(), [], 'a refused spec must not appear in the list')
  })
})

test('a one-off whose time has passed says it will never run again', () => {
  withStore((store) => {
    store.add({ kind: 'once', at: NOW - 1 })
    assert.equal(store.list()[0]?.nextAt, null)
  })
})

test('an unreadable file reads as an empty list, not a crash on startup', () => {
  withStore((store, file) => {
    store.add({ kind: 'daily', at: { hour: 9, minute: 0 } })
    assert.equal(existsSync(file), true)
    writeFileSync(file, '{ this is not json', 'utf8')
    assert.deepEqual(new ScheduledStore(file, () => NOW).list(), [])
  })
})

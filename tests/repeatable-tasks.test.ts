/**
 * @kind regression
 *
 * The Repeatable tasks minimal loop: input validation, the store's file and schedule computation,
 * and the runner's due/missed/failure rules (which reuse `scheduler.ts`'s `dueAt`).
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  RepeatableTaskRunner,
  RepeatableTaskStore
} from '../src/main/repeatable-tasks.js'
import {
  sanitizeRepeatableInput,
  sanitizeRepeatableSchedule,
  type RepeatableScheduleSpec
} from '../src/shared/repeatable-tasks.js'
import { repeatableTasksCopy } from '../src/renderer/src/copy/repeatable-tasks.js'

const tempFile = (): { file: string; cleanup: () => void } => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-repeatable-'))
  return { file: join(dir, 'repeatable-tasks.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const DAILY_9: RepeatableScheduleSpec = { kind: 'daily', at: { hour: 9, minute: 0 } }
const local = (year: number, month: number, day: number, hour: number, minute: number): number =>
  new Date(year, month - 1, day, hour, minute, 0, 0).getTime()

test('input validation trims, requires name and prompt, and refuses invalid schedules or enabled flags', () => {
  const clean = sanitizeRepeatableInput({
    name: '  Morning  ',
    prompt: '  Summarize the inbox  ',
    schedule: DAILY_9
  })
  assert.deepEqual(clean, {
    id: null,
    name: 'Morning',
    prompt: 'Summarize the inbox',
    schedule: DAILY_9,
    enabled: true
  })

  assert.equal(sanitizeRepeatableInput({ name: '   ', prompt: 'x' }), null)
  assert.equal(sanitizeRepeatableInput({ name: 'x', prompt: '   ' }), null)
  assert.equal(sanitizeRepeatableInput({ name: 'x'.repeat(81), prompt: 'x' }), null)
  assert.equal(sanitizeRepeatableInput({ name: 'x', prompt: 'x'.repeat(4001) }), null)
  assert.equal(sanitizeRepeatableInput({ name: 'x', prompt: 'x', enabled: 'yes' }), null)
  assert.equal(
    sanitizeRepeatableInput({ name: 'x', prompt: 'x', schedule: { kind: 'daily', at: { hour: 24, minute: 0 } } }),
    null
  )
  assert.equal(
    sanitizeRepeatableInput({ name: 'x', prompt: 'x', schedule: { kind: 'weekly', weekday: 7, at: { hour: 9, minute: 0 } } }),
    null
  )
  assert.equal(sanitizeRepeatableSchedule({ kind: 'once', at: Number.NaN }), null)
  assert.equal(sanitizeRepeatableInput({ name: 'x', prompt: 'x', schedule: null })?.schedule, null)
})

test('the store persists tasks, computes nextAt, updates by id, and refuses unknown ids', () => {
  const { file, cleanup } = tempFile()
  try {
    let clock = local(2026, 1, 1, 8, 0)
    const store = new RepeatableTaskStore(file, () => clock)

    const manual = store.save({ name: 'Manual', prompt: 'Do it' })
    assert.ok(manual !== null)
    assert.equal(manual.schedule, null)
    assert.equal(manual.nextAt, null)
    assert.equal(manual.lastRunAt, null)
    assert.equal(manual.createdAt, clock)

    const scheduled = store.save({ name: 'Daily', prompt: 'Brief me', schedule: DAILY_9 })
    assert.ok(scheduled !== null)
    assert.equal(scheduled.nextAt, local(2026, 1, 1, 9, 0))

    // A second store instance reads the same file.
    const reopened = new RepeatableTaskStore(file, () => clock)
    assert.deepEqual(reopened.list().map((row) => row.name), ['Manual', 'Daily'])

    clock += 60_000
    const updated = store.save({ id: scheduled.id, name: 'Daily renamed', prompt: 'Brief me briefly', schedule: null })
    assert.ok(updated !== null)
    assert.equal(updated.name, 'Daily renamed')
    assert.equal(updated.schedule, null)
    assert.equal(updated.createdAt, scheduled.createdAt, 'createdAt is kept on update')
    assert.equal(updated.updatedAt, clock)
    assert.equal(updated.lastRunAt, null)

    assert.equal(store.save({ id: 'missing', name: 'X', prompt: 'Y' }), null)
    assert.equal(store.setEnabled(manual.id, false), true)
    assert.equal(store.setEnabled(manual.id, false), false, 'no change is reported as false')
    assert.equal(store.remove(manual.id), true)
    assert.equal(store.remove(manual.id), false)
    assert.deepEqual(store.list().map((row) => row.name), ['Daily renamed'])
  } finally {
    cleanup()
  }
})

test('a corrupt file reads as empty instead of throwing', () => {
  const { file, cleanup } = tempFile()
  try {
    writeFileSync(file, '{ not json', 'utf8')
    assert.deepEqual(new RepeatableTaskStore(file).list(), [])
  } finally {
    cleanup()
  }
})

test('the runner fires a due task once, records the occurrence before running, and sends the saved prompt', async () => {
  const { file, cleanup } = tempFile()
  try {
    let clock = local(2026, 1, 1, 8, 0)
    const store = new RepeatableTaskStore(file, () => clock)
    const task = store.save({ name: 'Daily', prompt: 'Brief me', schedule: DAILY_9 })
    assert.ok(task !== null)

    const prompts: string[] = []
    const runner = new RepeatableTaskRunner({
      store,
      now: () => clock,
      run: async (due) => {
        prompts.push(due.prompt)
      }
    })

    clock = local(2026, 1, 1, 9, 1)
    assert.deepEqual(await runner.tick(), [task.id])
    assert.deepEqual(prompts, ['Brief me'])
    assert.equal(store.list()[0]?.lastRunAt, local(2026, 1, 1, 9, 0), 'lastRunAt is the occurrence, not the tick time')

    clock = local(2026, 1, 1, 9, 2)
    assert.deepEqual(await runner.tick(), [], 'the same occurrence is not run twice')
    assert.deepEqual(prompts, ['Brief me'])
  } finally {
    cleanup()
  }
})

test('several missed occurrences collapse into a skipped count and do not run', async () => {
  const { file, cleanup } = tempFile()
  try {
    let clock = local(2026, 1, 1, 8, 0)
    const store = new RepeatableTaskStore(file, () => clock)
    const task = store.save({ name: 'Daily', prompt: 'Brief me', schedule: DAILY_9 })
    assert.ok(task !== null)

    let runs = 0
    const runner = new RepeatableTaskRunner({
      store,
      now: () => clock,
      run: async () => {
        runs += 1
      }
    })

    clock = local(2026, 1, 4, 12, 0)
    assert.deepEqual(await runner.tick(), [])
    assert.equal(runs, 0, 'missed occurrences are not replayed')
    const row = store.list()[0]
    assert.equal(row?.lastRunAt, clock, 'skipped occurrences advance lastRunAt to now')
    assert.equal(row?.nextAt, local(2026, 1, 5, 9, 0))

    clock = local(2026, 1, 5, 9, 0)
    assert.deepEqual(await runner.tick(), [task.id])
    assert.equal(runs, 1)
  } finally {
    cleanup()
  }
})

test('disabled and manual-only tasks are never fired by the runner', async () => {
  const { file, cleanup } = tempFile()
  try {
    let clock = local(2026, 1, 1, 8, 0)
    const store = new RepeatableTaskStore(file, () => clock)
    assert.ok(store.save({ name: 'Manual', prompt: 'By hand' }))
    const disabled = store.save({ name: 'Off', prompt: 'Not now', schedule: DAILY_9 })
    assert.ok(disabled !== null)
    assert.equal(store.setEnabled(disabled.id, false), true)

    let runs = 0
    const runner = new RepeatableTaskRunner({
      store,
      now: () => clock,
      run: async () => {
        runs += 1
      }
    })
    clock = local(2026, 1, 2, 9, 5)
    assert.deepEqual(await runner.tick(), [])
    assert.equal(runs, 0)
  } finally {
    cleanup()
  }
})

test('a failed run is recorded, reported, and not retried on the next tick', async () => {
  const { file, cleanup } = tempFile()
  try {
    let clock = local(2026, 1, 1, 8, 0)
    const store = new RepeatableTaskStore(file, () => clock)
    const task = store.save({ name: 'Daily', prompt: 'Brief me', schedule: DAILY_9 })
    assert.ok(task !== null)

    const reports: Array<string | null> = []
    const runner = new RepeatableTaskRunner({
      store,
      now: () => clock,
      run: async () => {
        throw new Error('no model configured')
      },
      onRun: (_task, error) => reports.push(error)
    })

    clock = local(2026, 1, 1, 9, 1)
    assert.deepEqual(await runner.tick(), [task.id])
    assert.deepEqual(reports, ['no model configured'])
    assert.equal(store.list()[0]?.lastRunAt, local(2026, 1, 1, 9, 0))

    clock = local(2026, 1, 1, 9, 2)
    assert.deepEqual(await runner.tick(), [])
    assert.deepEqual(reports, ['no model configured'])
  } finally {
    cleanup()
  }
})

test('one failing task does not stop the other due tasks', async () => {
  const { file, cleanup } = tempFile()
  try {
    let clock = local(2026, 1, 1, 8, 0)
    const store = new RepeatableTaskStore(file, () => clock)
    const first = store.save({ name: 'First', prompt: 'One', schedule: DAILY_9 })
    const second = store.save({ name: 'Second', prompt: 'Two', schedule: DAILY_9 })
    assert.ok(first !== null && second !== null)

    const ran: string[] = []
    const runner = new RepeatableTaskRunner({
      store,
      now: () => clock,
      run: async (task) => {
        ran.push(task.name)
        if (task.name === 'First') throw new Error('boom')
      }
    })
    clock = local(2026, 1, 1, 9, 1)
    const ids = await runner.tick()
    assert.deepEqual(ids.sort(), [first.id, second.id].sort())
    assert.deepEqual(ran, ['First', 'Second'])
  } finally {
    cleanup()
  }
})

test('the repeatable-tasks copy has the same keys in both languages', () => {
  assert.deepEqual(
    Object.keys(repeatableTasksCopy('en')).sort(),
    Object.keys(repeatableTasksCopy('zh-CN')).sort()
  )
})

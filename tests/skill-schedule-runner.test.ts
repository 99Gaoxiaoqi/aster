/**
 * @kind regression
 *
 * The skill habit runner's two promises: a due habit runs exactly once, and one that failed is not
 * retried every minute for the rest of the day. Also the cleanup that keeps the state file from
 * collecting habits for skills that were deleted or had their schedule removed.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { dueSkillNames, emptyScheduleFile, scheduledSkills, SkillScheduleRunner } from '../src/main/skill-schedule-runner.js'
import { renderSkillFile } from '../src/shared/skill-file.js'

const at = (year: number, month: number, day: number, hour: number, minute = 0): number =>
  new Date(year, month - 1, day, hour, minute, 0, 0).getTime()

const skillFile = (schedule?: { freq: 'daily' | 'weekdays'; hour: number; minute: number }): string =>
  renderSkillFile({ sites: [], inputs: [], ...(schedule === undefined ? {} : { schedule }) }, '# Do it')

const directory = mkdtempSync(join(tmpdir(), 'aster-skill-schedule-'))
test.after(() => rmSync(directory, { recursive: true, force: true }))

test('only a file that declares a schedule is a habit', () => {
  const found = scheduledSkills([
    { name: 'plain', updatedAt: 1, content: skillFile() },
    { name: 'daily', updatedAt: 2, content: skillFile({ freq: 'daily', hour: 9, minute: 0 }) },
    { name: 'broken', updatedAt: 3, content: '---\nschedule: nonsense\n---\nbody' }
  ])
  assert.deepEqual(found.map((entry) => entry.name), ['daily'])
})

test('a habit written after its time today does not fire for this morning', () => {
  const skills = scheduledSkills([
    { name: 'digest', updatedAt: at(2026, 12, 7, 12), content: skillFile({ freq: 'daily', hour: 9, minute: 0 }) }
  ])
  assert.deepEqual(dueSkillNames(skills, emptyScheduleFile(), at(2026, 12, 7, 12, 30)), [])
})

test('a habit due now runs once and not again on the next check', async () => {
  const file = join(directory, 'once.json')
  const runs: string[] = []
  const runner = new SkillScheduleRunner({
    file,
    readSkills: () => [
      { name: 'digest', updatedAt: at(2026, 12, 6, 10), content: skillFile({ freq: 'daily', hour: 9, minute: 0 }) }
    ],
    run: async (skill) => {
      runs.push(skill.name)
    },
    now: () => at(2026, 12, 7, 9, 1)
  })
  assert.deepEqual(await runner.tick(), ['digest'])
  assert.deepEqual(await runner.tick(), [])
  assert.deepEqual(runs, ['digest'])
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { skills: Record<string, { lastRunAt: number }> }
  assert.equal(saved.skills.digest?.lastRunAt, at(2026, 12, 7, 9, 1))
})

test('a failed run still moves the schedule on: no retry every minute', async () => {
  const file = join(directory, 'failure.json')
  const failures: Array<string | null> = []
  const runner = new SkillScheduleRunner({
    file,
    readSkills: () => [
      { name: 'flaky', updatedAt: at(2026, 12, 6, 10), content: skillFile({ freq: 'daily', hour: 9, minute: 0 }) }
    ],
    run: async () => {
      throw new Error('no model')
    },
    now: () => at(2026, 12, 7, 9, 5),
    onRun: (_skill, error) => failures.push(error)
  })
  assert.deepEqual(await runner.tick(), ['flaky'])
  assert.deepEqual(await runner.tick(), [])
  assert.deepEqual(failures, ['no model'])
})

test('days closed are one catch-up run, never one per missed day', async () => {
  const file = join(directory, 'catch-up.json')
  const runs: string[] = []
  const runner = new SkillScheduleRunner({
    file,
    readSkills: () => [
      { name: 'brief', updatedAt: at(2026, 12, 1, 10), content: skillFile({ freq: 'daily', hour: 9, minute: 0 }) }
    ],
    run: async (skill) => {
      runs.push(skill.name)
    },
    now: () => at(2026, 12, 7, 12)
  })
  assert.deepEqual(await runner.tick(), ['brief'])
  assert.deepEqual(runs, ['brief'])
})

test('a removed or unscheduled skill drops its state, so a re-created one starts clean', async () => {
  const file = join(directory, 'cleanup.json')
  const runner = new SkillScheduleRunner({
    file,
    readSkills: () => [],
    run: async () => undefined,
    now: () => at(2026, 12, 7, 12)
  })
  // Seed via a tick with a habit, then remove it and tick again.
  const seeded = new SkillScheduleRunner({
    file,
    readSkills: () => [
      { name: 'gone', updatedAt: at(2026, 12, 7, 10), content: skillFile({ freq: 'daily', hour: 9, minute: 0 }) }
    ],
    run: async () => undefined,
    now: () => at(2026, 12, 7, 12)
  })
  await seeded.tick()
  await runner.tick()
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { skills: Record<string, unknown> }
  assert.deepEqual(Object.keys(saved.skills), [])
})

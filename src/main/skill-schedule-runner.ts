/**
 * The skill habit runner: which skill is due now, and what runs it once.
 *
 * Two decisions are deliberate:
 *
 *   - the last run is recorded **before** the run starts. A skill that fails (no model configured, a
 *     provider at its limit) must not be retried every minute for the rest of the day; the next
 *     occurrence is the next chance.
 *   - a missed occurrence is collapsed to one. The app was closed at 09:00 for three days means one run
 *     when it opens, not three page loads in a row - the same rule `scheduler.ts` argues for tasks.
 *
 * Everything testable lives in `dueSkillNames`; the class only adds the file and the clock.
 */
import { parseSkillFile, type SkillSchedule } from '../shared/skill-file'
import { scheduleDueAt, type SkillScheduleState } from '../shared/skill-schedule'
import { readJsonFile, writeJsonFileAtomic } from './store-file'

export interface ScheduledSkill {
  name: string
  /** The SKILL.md's own modification time, used as `since` the first time a skill is seen. */
  updatedAt: number
  schedule: SkillSchedule
}

export interface SkillScheduleFile {
  version: 1
  skills: Record<string, SkillScheduleState>
}

export const emptyScheduleFile = (): SkillScheduleFile => ({ version: 1, skills: {} })

/** The scheduled skills among the files on disk, parsing only those that carry a schedule line cheaply. */
export const scheduledSkills = (
  skills: ReadonlyArray<{ name: string; updatedAt: number; content: string }>
): ScheduledSkill[] => {
  const found: ScheduledSkill[] = []
  for (const skill of skills) {
    if (!/^schedule:/m.test(skill.content)) continue
    const schedule = parseSkillFile(skill.content).meta.schedule
    if (schedule === undefined) continue
    found.push({ name: skill.name, updatedAt: skill.updatedAt, schedule })
  }
  return found
}

/**
 * The names due at `now`, in the order the skills folder lists them.
 *
 * A skill seen for the first time is anchored at its own file time: a daily 09:00 skill written at
 * noon does not fire for this morning, which would be a run the person did not ask to happen yet.
 */
export const dueSkillNames = (
  skills: readonly ScheduledSkill[],
  state: SkillScheduleFile,
  now: number
): string[] => {
  const due: string[] = []
  for (const skill of skills) {
    const saved = state.skills[skill.name]
    const anchor: SkillScheduleState = saved ?? { lastRunAt: null, since: skill.updatedAt }
    if (scheduleDueAt(skill.schedule, anchor, now)) due.push(skill.name)
  }
  return due
}

const parseState = (raw: unknown): SkillScheduleFile => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return emptyScheduleFile()
  const skills: Record<string, SkillScheduleState> = {}
  const source = 'skills' in raw ? raw.skills : undefined
  if (source !== null && typeof source === 'object' && !Array.isArray(source)) {
    for (const [name, value] of Object.entries(source as Record<string, unknown>)) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      const record = value as { lastRunAt?: unknown; since?: unknown }
      const lastRunAt = typeof record.lastRunAt === 'number' && Number.isFinite(record.lastRunAt) ? record.lastRunAt : null
      const since = typeof record.since === 'number' && Number.isFinite(record.since) ? record.since : 0
      skills[name] = { lastRunAt, since }
    }
  }
  return { version: 1, skills }
}

const writeState = (file: string, state: SkillScheduleFile): void => {
  try {
    writeJsonFileAtomic(file, state)
  } catch {
    // An unwritable file means a skill may run twice after a restart; failing the app over it is worse.
  }
}

export interface SkillScheduleRunnerOptions {
  /** `skill-schedules.json` beside the other stores. */
  file: string
  /** The skills on disk, as the store lists them. */
  readSkills: () => ReadonlyArray<{ name: string; updatedAt: number; content: string }>
  /** One run. Rejections are the caller's to log; the schedule has already moved on. */
  run: (skill: ScheduledSkill) => Promise<void>
  now?: () => number
  /** Called after a run, so the shell can say what happened (the run card is the composer's). */
  onRun?: (skill: ScheduledSkill, error: string | null) => void
}

export class SkillScheduleRunner {
  private readonly options: SkillScheduleRunnerOptions
  private readonly now: () => number

  constructor(options: SkillScheduleRunnerOptions) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  /** Check every scheduled skill once. Returns the names it ran, in order. */
  async tick(): Promise<string[]> {
    const now = this.now()
    let skills: ScheduledSkill[]
    try {
      skills = scheduledSkills(this.options.readSkills())
    } catch {
      return []
    }
    const state = readJsonFile(this.options.file, parseState, emptyScheduleFile()).value
    // Drop habits that were removed or unscheduled, so a re-created skill starts clean.
    const live = new Set(skills.map((skill) => skill.name))
    for (const name of Object.keys(state.skills)) if (!live.has(name)) delete state.skills[name]
    for (const skill of skills) {
      if (state.skills[skill.name] === undefined) {
        state.skills[skill.name] = { lastRunAt: null, since: skill.updatedAt }
      }
    }
    const due = dueSkillNames(skills, state, now)
    if (due.length === 0) {
      writeState(this.options.file, state)
      return []
    }
    const ran: string[] = []
    for (const name of due) {
      const skill = skills.find((entry) => entry.name === name)
      if (skill === undefined) continue
      // Recorded before the attempt: a failed run is not retried every minute.
      state.skills[name] = { ...(state.skills[name] ?? { lastRunAt: null, since: skill.updatedAt }), lastRunAt: now }
      writeState(this.options.file, state)
      ran.push(name)
      let error: string | null = null
      try {
        await this.options.run(skill)
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught)
      }
      this.options.onRun?.(skill, error)
    }
    return ran
  }
}

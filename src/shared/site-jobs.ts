/**
 * Work site learning queues for an agent run with nobody at the computer.
 *
 * The file lives beside the skills (`<skills>/.site-jobs.json`) because a job is about a site's
 * notes: copying the skills folder takes the queue with it, and neither the agent nor the Activity
 * page needs a second store to agree with this one.
 *
 * Parsing is shared and strict on purpose. The agent writes the file, the Activity page reads it,
 * and a row that reaches the page with a kind it cannot name is a row the person cannot act on -
 * dropping it is honest, guessing a label for it is not.
 */
import { normaliseSite } from './skill-file'

export const SITE_JOB_KINDS = ['recon', 'command', 'verify'] as const

export type SiteJobKind = (typeof SITE_JOB_KINDS)[number]

/** What learning found worth doing on a site: an unattended run's instructions. */
export interface SiteJob {
  site: string
  kind: SiteJobKind
  task: string
}

/** A queued job, with the day it was queued and the day it was last tried. */
export interface QueuedSiteJob extends SiteJob {
  /** Local date, YYYY-MM-DD. */
  queued: string
  /** Local date of the last attempt; absent until it runs. */
  tried?: string
}

export interface SiteJobsFile {
  jobs: QueuedSiteJob[]
  /** Jobs run on each day, by local date. */
  ran: Record<string, number>
}

export const SITE_JOBS_FILE = '.site-jobs.json'

export const isSiteJobKind = (value: unknown): value is SiteJobKind =>
  typeof value === 'string' && (SITE_JOB_KINDS as readonly string[]).includes(value)

const MAX_TASK = 400

/** The file as the agent wrote it, with every row this build cannot use dropped. */
export const parseSiteJobs = (raw: unknown): SiteJobsFile => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { jobs: [], ran: {} }
  const source = raw as Record<string, unknown>
  const jobs: QueuedSiteJob[] = []
  if (Array.isArray(source.jobs)) {
    for (const entry of source.jobs) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
      const row = entry as Record<string, unknown>
      const site = typeof row.site === 'string' ? normaliseSite(row.site) : ''
      if (site === '' || !isSiteJobKind(row.kind) || typeof row.task !== 'string') continue
      jobs.push({
        site,
        kind: row.kind,
        task: row.task.slice(0, MAX_TASK),
        queued: typeof row.queued === 'string' ? row.queued : '',
        ...(typeof row.tried === 'string' ? { tried: row.tried } : {})
      })
    }
  }
  const ran: Record<string, number> = {}
  if (source.ran !== null && typeof source.ran === 'object' && !Array.isArray(source.ran)) {
    for (const [day, count] of Object.entries(source.ran as Record<string, unknown>)) {
      if (typeof count === 'number' && Number.isFinite(count) && count >= 0) ran[day] = count
    }
  }
  return { jobs, ran }
}

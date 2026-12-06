/**
 * The site learning queue, as the Activity page reads it.
 *
 * The agent owns the file; this is the read side, with the same parser, so a row the page shows is
 * a row the next job run could take. A file that cannot be read is "nothing queued" rather than an
 * error: an empty section is honest, and the agent will rewrite the file on its next queue change.
 */
import { join } from 'node:path'

import { SITE_JOBS_FILE, parseSiteJobs, type QueuedSiteJob } from '../shared/site-jobs'
import { readJsonFile } from './store-file'

export const readSiteJobs = (skillsDirectory: string): QueuedSiteJob[] =>
  readJsonFile(join(skillsDirectory, SITE_JOBS_FILE), parseSiteJobs, { jobs: [], ran: {} }).value.jobs

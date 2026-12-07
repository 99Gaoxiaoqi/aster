/**
 * What the agent learns about the sites it works on, kept in their skills.
 *
 * After a run that spent enough steps on a site - four tool calls, or one call that failed - the
 * background model reads what the agent did there and what it found, then writes that site's notes
 * again: how to do things, the endpoints, where the data is, the pitfalls. Each line ends with the
 * day a run last confirmed it, so a list that is checked by use does not need checking by hand;
 * a line no run has confirmed for STALE_DAYS goes.
 *
 * Only the agent's own messages are read, never the person's browsing history. That boundary is the
 * caller's to keep (it passes this run's slice of the transcript) and this module's to enforce: a
 * message whose role is not one of the agent's is ignored, whatever it carries.
 *
 * The notes go into ordinary site skills (`sites` in the frontmatter), so an agent that reaches a
 * site gets them back through the same catalog as any other skill. Changes are serialised per
 * skills folder and written whole or not at all (a temp file, renamed): several chats may learn at
 * once, and none may write over another's note.
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { localDate } from '../shared/activity'
import { coversHost, normaliseSite, parseSkillFile, renderSkillFile, type SkillMeta } from '../shared/skill-file'
import {
  parseSiteJobs,
  SITE_JOBS_FILE,
  type QueuedSiteJob,
  type SiteJob
} from '../shared/site-jobs'
import { SKILL_FILE_NAME, skillId } from '../main/skill-path'
import { readJsonFile, writeJsonFileAtomic } from '../main/store-file'

export type { QueuedSiteJob, SiteJob, SiteJobKind } from '../shared/site-jobs'

/** A run that took at least this many tool calls, or had one fail, has something to teach. */
export const MIN_CALLS = 4
/** The transcript the model reads, at most (characters). */
export const MAX_TRANSCRIPT = 40_000
/** Each tool result in it, at most. */
const MAX_RESULT = 800
/**
 * Tokens a day for learning, at most: not a quota (the switch is the control), a runaway loop's
 * guard far past a day's use.
 */
export const DAILY_TOKENS = 3_000_000
/** A line no run has confirmed for this long goes. */
export const STALE_DAYS = 90

/** The file beside the skills holding the day's spend and how many runs each site has taught. */
const STATE_FILE = '.site-learning.json'

/** Jobs a day, at most. */
const JOBS_A_DAY = 3
/** A job tried is not tried again for this long (it may not be worth it). */
const RETRY_DAYS = 14
/** Jobs waiting, at most (the oldest go). */
const MAX_JOBS = 20

/** One message of the agent's own run, as this module reads it. */
export interface RunMessage {
  role: string
  text?: string
  toolName?: string
  args?: unknown
  result?: unknown
  status?: string
  references?: Array<{ url?: string }>
}

/** What can appear in the transcript: the agent's request, its answers, and its tools' work. */
const AGENT_ROLES: Record<string, true> = { user: true, assistant: true, tool: true }

const resultOf = (message: RunMessage): string => {
  if (typeof message.result === 'string') return message.result
  if (message.result !== undefined) {
    try {
      return JSON.stringify(message.result)
    } catch {
      return String(message.result)
    }
  }
  return typeof message.text === 'string' ? message.text : ''
}

/**
 * The run as the model reads it: the request, each tool call and its result (cut), the answer.
 *
 * Every result is cut, and a transcript past MAX_TRANSCRIPT keeps its two ends: how a run came out
 * is decided by what it asked and what finally worked, not by the middle of a page it read.
 */
export function runTranscript(messages: readonly RunMessage[]): {
  text: string
  calls: number
  failed: number
} {
  const lines: string[] = []
  let calls = 0
  let failed = 0
  for (const message of messages) {
    if (AGENT_ROLES[message.role] !== true) continue
    if (message.role === 'user') {
      lines.push(`USER: ${(typeof message.text === 'string' ? message.text : '').slice(0, 2000)}`)
      continue
    }
    if (message.role === 'assistant') {
      const text = typeof message.text === 'string' ? message.text : ''
      if (text.trim() !== '') lines.push(`AGENT: ${text.slice(0, 1500)}`)
      continue
    }
    calls += 1
    const name = message.toolName ?? 'unknown'
    lines.push(`CALL ${name}: ${JSON.stringify(message.args ?? {}).slice(0, 1500)}`)
    const isError = message.status === 'error'
    if (isError) failed += 1
    const result = resultOf(message).replace(/\s+/g, ' ').slice(0, MAX_RESULT)
    lines.push(`${isError ? 'FAILED' : 'RESULT'}: ${result}`)
  }
  let text = lines.join('\n')
  if (text.length > MAX_TRANSCRIPT) {
    // Its end matters most (how it came out): cut from the middle.
    text = `${text.slice(0, MAX_TRANSCRIPT / 2)}\n…\n${text.slice(-MAX_TRANSCRIPT / 2)}`
  }
  return { text, calls, failed }
}

/** The tools whose work puts the run on a page; a tab merely listed is not a site the run worked on. */
const PAGE_TOOLS: Record<string, true> = {
  fetch_page: true,
  open_tab: true,
  navigate_tab: true,
  read_tab: true,
  screenshot_tab: true,
  download_video: true,
  media: true
}

const collectUrls = (value: unknown, into: Set<string>, depth: number): void => {
  if (depth > 4 || value === null || value === undefined) return
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) into.add(value)
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectUrls(entry, into, depth + 1)
    return
  }
  if (typeof value !== 'object') return
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if ((key === 'url' || key === 'URL') && typeof child === 'string' && /^https?:\/\//i.test(child)) into.add(child)
    else collectUrls(child, into, depth + 1)
  }
}

/**
 * The addresses of the pages this run worked on, from its own tool calls and their results.
 *
 * `list_tabs` is deliberately absent: a tab the agent could see is not a tab it worked on, and
 * learning about every site the person happened to have open is the privacy line this crosses.
 */
export function pagesFromRun(messages: readonly RunMessage[]): string[] {
  const urls = new Set<string>()
  for (const message of messages) {
    if (AGENT_ROLES[message.role] !== true) continue
    if (message.role === 'user') {
      for (const reference of message.references ?? []) {
        if (typeof reference.url === 'string' && /^https?:\/\//i.test(reference.url)) urls.add(reference.url)
      }
      continue
    }
    if (message.role !== 'tool' || PAGE_TOOLS[message.toolName ?? ''] !== true) continue
    collectUrls(message.args, urls, 0)
    collectUrls(message.result, urls, 0)
  }
  return [...urls]
}

/** The hosts a run worked on: http(s) pages only, hosts with a dot only, normalised and unique. */
export function workedHosts(pages: readonly string[]): string[] {
  const hosts: string[] = []
  for (const page of pages) {
    let host = ''
    try {
      const url = new URL(page)
      if (!/^https?:$/.test(url.protocol)) continue
      host = normaliseSite(url.hostname)
    } catch {
      continue
    }
    if (host.includes('.') && !hosts.includes(host)) hosts.push(host)
  }
  return hosts
}

export const SITE_SYSTEM = `You keep the notes a browser agent has on how websites work, so that next time it gets to a site it knows. You are given what the agent just did (its tool calls and their results) and the notes it already has for the sites it worked on. For each site, write its notes again in full, or leave it out when this run taught nothing about it.

Keep only what is true for anyone using the site and would save the agent effort next time, under these headings (leave a heading out when it has nothing):
- "## Overview": what the site is for, in a line; whether things need sign-in; limits worth knowing (regions, rate limits, a mobile-only feature).
- "## Page map": the pages that matter and their URL patterns (a search's ?q=, a page's address by id), and how to get to what isn't linked plainly ("Settings › Security, from the avatar menu").
- "## How to": the tasks done there, one line each, saying the best way first — an endpoint, a saved read-only command, or the clicks — then the fallback ("Subtitles: the video page's cid → /x/player/v2?cid=… → subtitle.subtitles[].subtitle_url (JSON); fallback: the CC menu").
- "## Endpoints": method, path, the parameters that matter, what comes back, sign-in needed or not (network reads).
- "## Where the data is": where a page keeps its data when it's easier than its DOM (a JSON in a script tag, window.__INITIAL_STATE__, an API the page calls) and the selectors that hold when the DOM is the way.
- "## Pitfalls": what didn't work and what did instead, a step needed first, waits, sign-in or bot walls.
Never keep the user's data (names, emails, ids, messages, amounts), credentials or tokens, or details of this one task. Only what a strong model wouldn't know by itself, each line short and plain, no generic advice. A line with no (✓ date) was written by the user: keep it as it is, word for word.

Each line ends with the date a run last confirmed it, as (✓ YYYY-MM-DD). This run's date confirms what it relied on and saw work; a line this run showed to be wrong is corrected (today's date) or removed. Lines this run didn't touch keep their date. Merge duplicates; keep each site's notes under 60 lines.

Count how often a task is done on a site in its line, like "- Search posts: … (done 3×)".

Then say what is worth doing in the background, when nobody is at the computer, by an agent that can read pages but changes nothing (at most one job per site, and only when it would clearly pay off):
- "recon": a site the agent keeps coming back to (learned from 2 runs or more) whose notes have no endpoints — find its API and check the useful ones.
- "command": a reading task done 3 times or more with a known endpoint — make it a read-only command, tried before it's kept. Say the task and its arguments.
- "verify": this run showed notes or a command no longer work, in a way it couldn't settle — check them again.

Answer with JSON only: {"sites": {"<host>": "<the notes, markdown>"}, "jobs": [{"site": "<host>", "kind": "recon"|"command"|"verify", "task": "<what to do, one sentence>"}]} — hosts as given; "jobs" may be empty.`

/** One background turn: the agent process owns the model choice, this decides what to ask. */
export interface LearnModelRequest {
  system: string
  prompt: string
  maxTokens: number
}

export interface LearnOptions {
  skillsDir: string
  /** The addresses of the pages the run worked on. */
  pages: readonly string[]
  /** This run's own messages (the agent's transcript since it started). */
  messages: readonly RunMessage[]
  interpret: (request: LearnModelRequest) => Promise<string>
  /** Injected by tests; a real run uses the moment it ended. */
  now?: Date
}

interface Spend {
  day: string
  tokens: number
  /** How many runs have taught each host: the "learned from 2 runs" hint, kept out of skill files. */
  runs: Record<string, number>
}

const emptySpend = (): Spend => ({ day: '', tokens: 0, runs: {} })

const parseSpend = (raw: unknown): Spend => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return emptySpend()
  const source = raw as Record<string, unknown>
  const runs: Record<string, number> = {}
  if (source.runs !== null && typeof source.runs === 'object' && !Array.isArray(source.runs)) {
    for (const [host, count] of Object.entries(source.runs as Record<string, unknown>)) {
      const site = normaliseSite(host)
      if (site !== '' && typeof count === 'number' && Number.isFinite(count) && count > 0) runs[site] = count
    }
  }
  return {
    day: typeof source.day === 'string' ? source.day : '',
    tokens: typeof source.tokens === 'number' && Number.isFinite(source.tokens) ? Math.max(0, source.tokens) : 0,
    runs
  }
}

const stateFile = (dir: string): string => join(dir, STATE_FILE)

const readSpend = (dir: string): Spend => readJsonFile(stateFile(dir), parseSpend, emptySpend()).value

/** Tokens a day spent: not a quota (the switch is the control), a runaway loop's guard. */
export const spentToday = (spend: Spend, day: string): number => (spend.day === day ? spend.tokens : 0)

/**
 * The model's own accounting is not available from every runner, so this is an estimate: four
 * characters a token is plain for English prose and cautious for JSON. It only ever guards a
 * runaway, and a guard that is roughly right is better than a budget the runners report unevenly.
 */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4)

/** Lines whose last confirmation is older than STALE_DAYS gone, and headings left with none. */
export function dropStale(notes: string, today: Date): string {
  const cutoff = today.getTime() - STALE_DAYS * 86_400_000
  const lines = notes.split('\n').filter((line) => {
    const match = /\(✓ (\d{4}-\d{2}-\d{2})\)\s*$/.exec(line)
    return match === null || Date.parse(match[1] ?? '') >= cutoff
  })
  return lines
    .filter((line, index) => {
      if (!/^#+\s/.test(line)) return true
      const next = lines.slice(index + 1).find((entry) => entry.trim() !== '')
      return next !== undefined && !/^#+\s/.test(next)
    })
    .join('\n')
    .trim()
}

// ---------------------------------------------------------------- skills

interface SiteSkill {
  id: string
  meta: SkillMeta
  instructions: string
}

/** The saved skills that are about sites (they name at least one host). */
async function readSiteSkills(dir: string): Promise<SiteSkill[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const skills: SiteSkill[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const file = join(dir, entry.name, SKILL_FILE_NAME)
    let content: string
    try {
      content = await readFile(file, 'utf8')
    } catch {
      continue
    }
    const parsed = parseSkillFile(content)
    if (parsed.meta.sites.length === 0) continue
    skills.push({ id: entry.name, meta: parsed.meta, instructions: parsed.body })
  }
  return skills
}

const skillFor = (skills: readonly SiteSkill[], host: string): SiteSkill | undefined =>
  skills.find((skill) => skill.meta.sites.some((site) => coversHost(site, host)))

/** `id`, else `id-2`, `id-3`… (a folder of that name already taken by something that is not this skill). */
export const unusedSkillId = (dir: string, id: string): string => {
  if (!existsSync(join(dir, id))) return id
  for (let number = 2; ; number += 1) {
    const candidate = `${id}-${number}`
    if (!existsSync(join(dir, candidate))) return candidate
  }
}

let tempCounter = 0

/** A skill's SKILL.md, written whole or not at all (a temp file, renamed). */
export async function writeSkillFile(dir: string, id: string, content: string): Promise<void> {
  const file = join(dir, id, SKILL_FILE_NAME)
  await mkdir(dirname(file), { recursive: true })
  tempCounter += 1
  const temporary = `${file}.${process.pid}-${Date.now()}-${tempCounter}.tmp`
  await writeFile(temporary, content, 'utf8')
  try {
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

// ---------------------------------------------------------------- serialisation

const tails = new Map<string, Promise<unknown>>()

/**
 * Changes to the skills in `skillsDir` (learning after a run; in several chats at once), one at a
 * time, each on the skills as they are when it runs — so none writes over another's note, and two
 * never make the same new skill.
 */
export function changeSkills<T>(skillsDir: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(skillsDir)
  const previous = tails.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  tails.set(key, next)
  return next.finally(() => {
    if (tails.get(key) === next) tails.delete(key)
  })
}

// ---------------------------------------------------------------- learning

interface Answer {
  sites: Record<string, unknown>
  jobs: unknown
}

/** The first JSON object in a model's reply (it may wrap it in a fence or words). */
const parseAnswer = (text: string): Answer => {
  const match = /\{[\s\S]*\}/.exec(text)
  if (match === null) return { sites: {}, jobs: [] }
  try {
    const parsed = JSON.parse(match[0]) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { sites: {}, jobs: [] }
    const answer = parsed as Record<string, unknown>
    const sites =
      answer.sites !== null && typeof answer.sites === 'object' && !Array.isArray(answer.sites)
        ? (answer.sites as Record<string, unknown>)
        : {}
    return { sites, jobs: answer.jobs }
  } catch {
    return { sites: {}, jobs: [] }
  }
}

/** The model's suggested jobs this build can act on, in the shape the queue stores. */
const acceptedJobs = (raw: unknown, hosts: readonly string[]): SiteJob[] => {
  if (!Array.isArray(raw)) return []
  const jobs: SiteJob[] = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const row = entry as Record<string, unknown>
    const site = typeof row.site === 'string' ? normaliseSite(row.site) : ''
    const kind = row.kind
    const task = typeof row.task === 'string' ? row.task.trim() : ''
    if (site === '' || task === '' || !hosts.some((host) => coversHost(site, host))) continue
    if (kind !== 'recon' && kind !== 'command' && kind !== 'verify') continue
    jobs.push({ site, kind, task: task.slice(0, 400) })
  }
  return jobs
}

/**
 * Learn from a run that has ended (nothing when it was short, worked on no site, or the day's
 * budget is spent). Returns the hosts whose notes were written.
 */
export async function learnFromRun(options: LearnOptions): Promise<string[]> {
  const hosts = workedHosts(options.pages)
  if (hosts.length === 0) return []
  const run = runTranscript(options.messages)
  if (run.calls < MIN_CALLS && run.failed === 0) return []
  const now = options.now ?? new Date()
  const day = localDate(now.getTime())
  // Read before spending: a day that is already gone spends nothing.
  if (spentToday(readSpend(options.skillsDir), day) >= DAILY_TOKENS) return []

  const before = await readSiteSkills(options.skillsDir)
  const spend = readSpend(options.skillsDir)
  const skillForHost = (host: string): SiteSkill | undefined => skillFor(before, host)
  const known = hosts
    .map((host) => {
      const skill = skillForHost(host)
      const runs = Object.entries(spend.runs).find(([site]) => coversHost(site, host))?.[1]
      const learned = runs === undefined || runs === 0 ? '' : ` (learned from ${runs} runs)`
      return `### ${host}${learned}\n${skill?.instructions || '(no notes yet)'}`
    })
    .join('\n\n')
  const prompt = `Today: ${day}\n\nSites the agent worked on, and their notes now:\n\n${known}\n\nWhat the agent did:\n\n${run.text}`
  const reply = await options.interpret({ system: SITE_SYSTEM, prompt, maxTokens: 4000 })
  const answer = parseAnswer(reply)
  const cost = estimateTokens(SITE_SYSTEM) + estimateTokens(prompt) + estimateTokens(reply)

  return changeSkills(options.skillsDir, async () => {
    // Read again: another chat may have learned while this model was reading, and its spend and
    // its note are both the state this write must start from.
    const latest = readSpend(options.skillsDir)
    const used = spentToday(latest, day)
    writeJsonFileAtomic(stateFile(options.skillsDir), {
      day,
      tokens: used + cost,
      runs: { ...latest.runs }
    } satisfies Spend)

    const jobs = acceptedJobs(answer.jobs, hosts)
    if (jobs.length > 0) queueJobs(options.skillsDir, jobs, day)

    const written: string[] = []
    const current = await readSiteSkills(options.skillsDir)
    const runs = { ...latest.runs }
    for (const [rawHost, value] of Object.entries(answer.sites)) {
      if (typeof value !== 'string' || value.trim() === '') continue
      const host = normaliseSite(rawHost)
      // A site's notes cover its subdomains: github.com's for a run on gist.github.com.
      if (host === '' || !hosts.some((knownHost) => coversHost(host, knownHost))) continue
      const existing = skillFor(current, host)
      const meta: SkillMeta = existing?.meta ?? {
        name: host,
        description: `How ${host} works: what the agent has learned there`,
        sites: [host],
        inputs: []
      }
      // Lines noted since the model was given the notes stay, after its rewrite.
      const seen = new Set((skillFor(before, host)?.instructions ?? '').split('\n'))
      const since = (existing?.instructions ?? '')
        .split('\n')
        .filter((line) => line.trim() !== '' && !seen.has(line))
      const notes = [dropStale(value, now), ...since].filter((line) => line !== '').join('\n')
      if (notes === '' || notes === (existing?.instructions ?? '')) continue
      const id = existing?.id ?? unusedSkillId(options.skillsDir, skillId(host))
      await writeSkillFile(options.skillsDir, id, renderSkillFile(meta, notes))
      runs[host] = (runs[host] ?? 0) + 1
      written.push(host)
    }
    if (written.length > 0) {
      writeJsonFileAtomic(stateFile(options.skillsDir), {
        day,
        tokens: used + cost,
        runs
      } satisfies Spend)
    }
    return written
  })
}

// ---------------------------------------------------------------- background jobs

const jobsFile = (dir: string): string => join(dir, SITE_JOBS_FILE)

export const readJobs = (dir: string): { jobs: QueuedSiteJob[]; ran: Record<string, number> } =>
  readJsonFile(jobsFile(dir), parseSiteJobs, { jobs: [], ran: {} }).value

const sameJob = (left: SiteJob, right: SiteJob): boolean =>
  left.site === right.site &&
  left.kind === right.kind &&
  (left.kind !== 'command' || left.task === right.task)

/** One job queued (a run's model asked for it). */
export function queueSiteJob(dir: string, job: SiteJob, day: string): void {
  queueJobs(dir, [job], day)
}

function queueJobs(dir: string, jobs: readonly SiteJob[], day: string): void {
  if (jobs.length === 0) return
  const file = readJobs(dir)
  for (const job of jobs) {
    if (!file.jobs.some((queued) => sameJob(queued, job))) file.jobs.push({ ...job, queued: day })
  }
  file.jobs = file.jobs.slice(-MAX_JOBS)
  writeJsonFileAtomic(jobsFile(dir), file)
}

/** The next job to run today, marked tried (none: nothing waits, or today's are done). */
export function takeJob(dir: string, day: string): SiteJob | null {
  const file = readJobs(dir)
  if ((file.ran[day] ?? 0) >= JOBS_A_DAY) return null
  const ready = (job: QueuedSiteJob): boolean =>
    job.tried === undefined || Date.parse(day) - Date.parse(job.tried) >= RETRY_DAYS * 86_400_000
  const job = file.jobs.find(ready)
  if (job === undefined) return null
  job.tried = day
  file.ran = { [day]: (file.ran[day] ?? 0) + 1 }
  writeJsonFileAtomic(jobsFile(dir), file)
  return { site: job.site, kind: job.kind, task: job.task }
}

/** A job done (its run ended well): off the queue. */
export function finishJob(dir: string, job: SiteJob): void {
  const file = readJobs(dir)
  file.jobs = file.jobs.filter((queued) => !sameJob(queued, job))
  writeJsonFileAtomic(jobsFile(dir), file)
}

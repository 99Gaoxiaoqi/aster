/**
 * The skills market, main-process half: fetch an index, keep the last good copy, and reconcile it with
 * the skills on disk.
 *
 * Three rules shape this file.
 *
 *   **The last good copy is a first-class answer.** A fetch that fails does not empty the market: the
 *     page shows the previous entries and when they were fetched, because "the server is down" and
 *     "there is no market" are different facts and the screen has to be able to say which one it is.
 *
 *   **A skill the person edited is theirs.** The publisher's version cannot overwrite it silently.
 *     That is why every installed entry keeps the hash of the file Aster wrote: comparing it with the
 *     file now detects a hand edit without asking the person to promise they did not edit it.
 *
 *   **Every failure is a value.** No method throws for a network problem, an invalid index or a
 *     refused overwrite. The caller draws the reason; a rejected promise would become an unhandled
 *     error in a settings page nobody can see from the outside.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import {
  MARKET_MAX_INDEX_BYTES,
  isMarketId,
  marketEntryState,
  parseMarketIndex,
  type MarketEntry,
  type MarketSkill,
  type MarketView
} from '../shared/skill-market'
import { coversHost, parseSkillFile, renderSkillFile, type SkillMeta } from '../shared/skill-file'

/** What a skill added from the market keeps about its origin. */
export interface InstalledRecord {
  /** The local name (the file without `.md`); not always the market id when a folder was taken. */
  folder: string
  version: string
  /** sha256 of the content Aster wrote, so an edit is detectable. */
  hash: string
  /** The market version whose content that hash describes. */
  marketVersion: string
}

interface MarketFile {
  version: 1
  url: string
  fetchedAt: number
  lastError: string | null
  skills: MarketSkill[]
  installed: Record<string, InstalledRecord>
}

const EMPTY_FILE: MarketFile = { version: 1, url: '', fetchedAt: 0, lastError: null, skills: [], installed: {} }

/** The slice of the local skills store this module needs. Narrow so a test can fake it. */
export interface MarketSkills {
  list(): Array<{ name: string; file: string; updatedAt: number }>
  read(name: string): string
  save(name: string, content: string): { name: string; file: string; updatedAt: number }
}

export interface FetchText {
  (url: string, options: { timeoutMs: number; maxBytes: number }): Promise<string>
}

/** The production fetch: bounded in time and in bytes, and it says why, because "offline" hides five causes. */
const fetchText: FetchText = async (url, options) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const declared = Number(response.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > options.maxBytes) throw new Error('the index is too large')
    const text = await response.text()
    if (new TextEncoder().encode(text).length > options.maxBytes) throw new Error('the index is too large')
    return text
  } catch (error) {
    if (controller.signal.aborted) throw new Error('the request timed out')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

const hashText = (text: string): string => createHash('sha256').update(text).digest('hex')

/** A file read back for comparison: its metadata and the hash of its exact content. */
interface LocalSkill {
  name: string
  content: string
  hash: string
  meta: SkillMeta
}

export interface SkillMarketOptions {
  file: string
  skills: MarketSkills
  fetchText?: FetchText
  now?: () => number
  /** How long one fetch may take. */
  timeoutMs?: number
}

export class SkillMarket {
  private readonly file: string
  private readonly skills: MarketSkills
  private readonly doFetch: FetchText
  private readonly now: () => number
  private readonly timeoutMs: number
  private data: MarketFile | null = null
  private refreshing: Promise<MarketView> | null = null

  constructor(options: SkillMarketOptions) {
    this.file = options.file
    this.skills = options.skills
    this.doFetch = options.fetchText ?? fetchText
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  /** The stored file, read once and then kept. A corrupt file is an empty market, not a thrown error. */
  private read(): MarketFile {
    if (this.data !== null) return this.data
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<MarketFile>
      this.data = {
        version: 1,
        url: typeof parsed.url === 'string' ? parsed.url : '',
        fetchedAt: typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0,
        lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
        skills: Array.isArray(parsed.skills) ? parsed.skills : [],
        installed: parsed.installed !== null && typeof parsed.installed === 'object' && !Array.isArray(parsed.installed)
          ? (parsed.installed as Record<string, InstalledRecord>)
          : {}
      }
    } catch {
      this.data = structuredClone(EMPTY_FILE)
    }
    return this.data
  }

  private write(): void {
    const data = this.read()
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    } catch {
      // A cache that cannot be written is a cache that lives one session: worse, but not a reason to
      // fail an add the person just asked for.
    }
  }

  /** Every local skill, read once per view so fifty entries do not re-read one file fifty times. */
  private localSkills(): Map<string, LocalSkill> {
    const local = new Map<string, LocalSkill>()
    for (const entry of this.skills.list()) {
      try {
        const content = this.skills.read(entry.name)
        local.set(entry.name, { name: entry.name, content, hash: hashText(content), meta: parseSkillFile(content).meta })
      } catch {
        continue
      }
    }
    return local
  }

  /**
   * The installed record for a market skill: by market id, or by the name it was given. The name
   * fallback is what makes a market file survive someone restoring a backup of their skills folder
   * without the sidecar.
   */
  private installedFor(id: string, local: Map<string, LocalSkill>): { folder: string; record?: InstalledRecord } {
    const data = this.read()
    const record = data.installed[id]
    if (record !== undefined && local.has(record.folder)) return { folder: record.folder, record }
    // A file whose frontmatter points at this entry is ours even when the record was lost: the
    // frontmatter is part of the skill and travels with a copy.
    for (const skill of local.values()) {
      if (skill.meta.source !== undefined && skill.meta.source === (data.skills.find((entry) => entry.id === id)?.source ?? '')) {
        return { folder: skill.name }
      }
    }
    return { folder: record?.folder ?? id, ...(record === undefined ? {} : { record }) }
  }

  private entries(): { entries: MarketEntry[]; problems: string[] } {
    const data = this.read()
    const local = this.localSkills()
    const problems: string[] = []
    const entries: MarketEntry[] = []
    for (const skill of data.skills) {
      const { folder, record } = this.installedFor(skill.id, local)
      const file = local.get(folder)
      const localVersion = file?.meta.version ?? record?.version ?? ''
      const installed = file !== undefined
      const modified = installed && record !== undefined && file.hash !== record.hash
      entries.push({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        sites: skill.sites,
        ...(skill.icon === undefined ? {} : { icon: skill.icon }),
        version: skill.version,
        ...(skill.source === undefined ? {} : { source: skill.source }),
        instructions: skill.instructions,
        state: marketEntryState({ installed, localVersion, marketVersion: skill.version, modified }),
        ...(installed ? { localName: folder } : {}),
        ...(localVersion === '' ? {} : { localVersion })
      })
    }
    return { entries, problems }
  }

  /** What the page draws, without going to the network. */
  view(url: string): MarketView {
    const data = this.read()
    if (url.trim() === '') {
      return { enabled: false, url: '', fetchedAt: null, error: null, entries: [], problems: [] }
    }
    const { entries, problems } = this.entries()
    return {
      enabled: true,
      url,
      fetchedAt: data.fetchedAt > 0 ? data.fetchedAt : null,
      error: data.lastError,
      entries,
      problems
    }
  }

  /** One refresh at a time: opening the tab twice must not fetch the index twice. */
  refresh(url: string): Promise<MarketView> {
    if (url.trim() === '') return Promise.resolve(this.view(''))
    if (this.refreshing !== null) return this.refreshing
    this.refreshing = this.refreshNow(url.trim()).finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  private async refreshNow(url: string): Promise<MarketView> {
    const data = this.read()
    try {
      const text = await this.doFetch(url, { timeoutMs: this.timeoutMs, maxBytes: MARKET_MAX_INDEX_BYTES })
      const parsed = parseMarketIndex(JSON.parse(text))
      if (parsed.skills.length === 0) throw new Error('the index has no usable skills')
      this.data = {
        ...data,
        url,
        fetchedAt: this.now(),
        lastError: parsed.problems.length > 0 ? parsed.problems.slice(0, 3).join('; ') : null,
        skills: parsed.skills
      }
      this.write()
      const view = this.view(url)
      return { ...view, problems: parsed.problems }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      this.data = { ...data, url, lastError: reason }
      this.write()
      return this.view(url)
    }
  }

  /** A folder for an added skill: the id, or `id-2`, `id-3` when a different skill owns that name. */
  private folderFor(id: string, local: Map<string, LocalSkill>, allowed: string | undefined): string {
    if (!local.has(id) || local.get(id)?.name === allowed) return id
    for (let suffix = 2; suffix < 100; suffix += 1) {
      const candidate = `${id}-${suffix}`
      if (!local.has(candidate)) return candidate
    }
    return `${id}-${this.now()}`
  }

  /** Writes one market entry as a local skill and records what was written. */
  private install(skill: MarketSkill, folder: string): InstalledRecord {
    const local = this.localSkills()
    const existing = local.get(folder)
    const meta: SkillMeta = {
      name: skill.name,
      description: skill.description,
      version: skill.version,
      ...(skill.source === undefined ? {} : { source: skill.source }),
      sites: skill.sites,
      ...(skill.icon === undefined ? {} : { icon: skill.icon }),
      inputs: existing?.meta.inputs ?? parseSkillFile(skill.instructions).meta.inputs
    }
    const content = renderSkillFile(meta, parseSkillFile(skill.instructions).body)
    const saved = this.skills.save(folder, content)
    const record: InstalledRecord = {
      folder: saved.name,
      version: skill.version,
      hash: hashText(content),
      marketVersion: skill.version
    }
    return record
  }

  add(id: string): { ok: true; name: string } | { ok: false; state: 'missing'; reason: string } {
    const skill = this.read().skills.find((entry) => entry.id === id)
    if (skill === undefined || !isMarketId(id)) return { ok: false, state: 'missing', reason: '这个技能已经不在市场里了' }
    const local = this.localSkills()
    const { folder } = this.installedFor(id, local)
    const target = local.has(folder) && this.installedFor(id, local).record === undefined
      ? this.folderFor(id, local, undefined)
      : folder
    const saved = this.install(skill, target)
    this.data = { ...this.read(), installed: { ...this.read().installed, [id]: saved } }
    this.write()
    return { ok: true, name: saved.folder }
  }

  update(id: string, force: boolean): { ok: boolean; state: 'added' | 'update' | 'confirm' | 'missing' | 'done'; name?: string; reason?: string } {
    const skill = this.read().skills.find((entry) => entry.id === id)
    if (skill === undefined) return { ok: false, state: 'missing', reason: '这个技能已经不在市场里了' }
    const local = this.localSkills()
    const { folder, record } = this.installedFor(id, local)
    const file = local.get(folder)
    if (file === undefined) {
      const saved = this.install(skill, folder)
      this.data = { ...this.read(), installed: { ...this.read().installed, [id]: saved } }
      this.write()
      return { ok: true, state: 'done', name: saved.folder }
    }
    const modified = record !== undefined && file.hash !== record.hash
    const state = marketEntryState({
      installed: true,
      localVersion: file.meta.version ?? record?.version ?? '',
      marketVersion: skill.version,
      modified
    })
    if (state === 'added') return { ok: true, state: 'added', name: folder }
    if (state === 'confirm' && !force) return { ok: false, state: 'confirm', name: folder, reason: '这个技能你改过，确认后才覆盖' }
    const saved = this.install(skill, folder)
    this.data = { ...this.read(), installed: { ...this.read().installed, [id]: saved } }
    this.write()
    return { ok: true, state: 'done', name: saved.folder }
  }

  /** Update everything that can update without asking. Returns the names that changed. */
  autoUpdate(url: string): string[] {
    const data = this.read()
    if (url.trim() === '' || data.skills.length === 0) return []
    const changed: string[] = []
    for (const skill of data.skills) {
      const local = this.localSkills()
      const { folder, record } = this.installedFor(skill.id, local)
      const file = local.get(folder)
      if (file === undefined || record === undefined) continue
      const state = marketEntryState({
        installed: true,
        localVersion: file.meta.version ?? record.version,
        marketVersion: skill.version,
        modified: file.hash !== record.hash
      })
      if (state !== 'update') continue
      const saved = this.install(skill, folder)
      this.data = { ...this.read(), installed: { ...this.read().installed, [skill.id]: saved } }
      changed.push(saved.folder)
    }
    if (changed.length > 0) this.write()
    return changed
  }

  /** Whether a local skill covers a host, for the agent's welcome and the address-bar offer. */
  static covers(site: string, host: string): boolean {
    return coversHost(site, host)
  }
}

/**
 * Ad-blocking subscriptions: the public filter lists, fetched on a schedule and compiled off the main
 * thread.
 *
 * Three choices, each one where a simpler design would look better and behave worse:
 *
 *   - **Compiling happens in a worker.** EasyList plus EasyPrivacy is roughly a hundred thousand lines;
 *     parsing that in main is a frozen window for as long as it takes. The worker is created per build
 *     and terminated, so its memory goes back instead of staying resident between daily refreshes.
 *
 *   - **A compiled list is cached per file, keyed by its URL.** A restart does not refetch, and a list
 *     that fails to compile keeps its previous copy - a bad download must not empty the blocker.
 *
 *   - **A failed fetch is reported, not retried in a loop.** The shipped deadline is a day; trying again
 *     every minute because the network is down is noise in the log and load on a captive portal.
 *
 * The compiled shape is this app's own (`CompiledRule`), not ABP text: the matcher already refuses the
 * options it cannot honour, and refusing them once, in the worker, is cheaper than on every request.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

import { net } from 'electron'

import { readJsonFile, writeJsonFileAtomic } from './store-file'

import type { CompiledRule } from './adblock'

export interface AdblockList {
  id: string
  name: string
  url: string
  /** A list for Chinese-language sites; enabled by the user, never silently. */
  chinese?: boolean
}

/**
 * The lists offered. EasyList is the de-facto base; EasyPrivacy is the tracking half; uBlock Origin's
 * base list is a superset of common ad rules that EasyList does not carry.
 */
export const ADBLOCK_LISTS: readonly AdblockList[] = [
  { id: 'easylist', name: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt' },
  { id: 'easyprivacy', name: 'EasyPrivacy', url: 'https://easylist.to/easylist/easyprivacy.txt' },
  {
    id: 'easylist-china',
    name: 'EasyList China',
    url: 'https://easylist-downloads.adblockplus.org/easylistchina.txt',
    chinese: true
  }
]

/** Lists a fresh profile downloads: the two that make blocking useful without a language choice. */
export const DEFAULT_LISTS = ['easylist', 'easyprivacy']

/** A day, as Chrome's own subscription refresh interval. */
export const REFRESH_MS = 24 * 60 * 60 * 1000

interface CachedList {
  /** What the cache was built from; a list whose URL moved is refetched. */
  url: string
  updated: number
  rules: CompiledRule[]
  invalid: number
}

export interface ListInfo {
  id: string
  name: string
  url: string
  enabled: boolean
  rules: number
  invalid: number
  updated: number | null
}

export interface SubscriptionReport {
  lists: ListInfo[]
  /** The oldest fetch among the enabled lists, or null when none has been fetched. */
  updated: number | null
  /** Requests from the last refresh that failed, by list id. */
  failures: string[]
}

interface SubscriptionsState {
  enabled: string[]
}

export interface SubscriptionOptions {
  fetchText?: (url: string) => Promise<string>
  /** Injected by tests: text in, compiled rules out (normally the worker). */
  compile?: (text: string) => Promise<{ rules: CompiledRule[]; invalid: number }>
  now?: () => number
}

const emptyState = (): SubscriptionsState => ({ enabled: [...DEFAULT_LISTS] })

const sanitizeState = (raw: unknown): SubscriptionsState => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return emptyState()
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.enabled)) return emptyState()
  const known = new Set(ADBLOCK_LISTS.map((list) => list.id))
  const enabled: string[] = []
  for (const id of record.enabled) {
    if (typeof id === 'string' && known.has(id) && !enabled.includes(id)) enabled.push(id)
  }
  return { enabled }
}

const sanitizeCache = (raw: unknown): CachedList | null => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.url !== 'string' || !Array.isArray(record.rules)) return null
  if (typeof record.updated !== 'number' || !Number.isFinite(record.updated)) return null
  return {
    url: record.url,
    updated: record.updated,
    rules: record.rules.filter(
      (rule): rule is CompiledRule =>
        rule !== null &&
        typeof rule === 'object' &&
        typeof (rule as CompiledRule).source === 'string' &&
        Array.isArray((rule as CompiledRule).types)
    ),
    invalid: typeof record.invalid === 'number' ? record.invalid : 0
  }
}

export class AdblockSubscriptions {
  private readonly dir: string
  private readonly fetchText: (url: string) => Promise<string>
  private readonly compile: (text: string) => Promise<{ rules: CompiledRule[]; invalid: number }>
  private readonly now: () => number
  private state: SubscriptionsState
  private readonly cache = new Map<string, CachedList>()
  private refreshing: Promise<string[]> | null = null
  private failures: string[] = []
  /** Called after the enabled set or the compiled rules changed, so the network layer re-indexes. */
  onChange: (() => void) | null = null

  constructor(dir: string, options: SubscriptionOptions = {}) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
    this.fetchText = options.fetchText ?? fetchList
    this.compile = options.compile ?? compileInWorker
    this.now = options.now ?? Date.now
    this.state = readJsonFile<SubscriptionsState>(
      join(dir, 'subscriptions.json'),
      sanitizeState,
      emptyState()
    ).value
    for (const list of ADBLOCK_LISTS) {
      const cached = readJsonFile<CachedList | null>(
        join(dir, `${list.id}.json`),
        sanitizeCache,
        null
      ).value
      if (cached !== null && cached.url === list.url) this.cache.set(list.id, cached)
    }
  }

  /** The enabled list ids, in definition order. */
  enabled(): string[] {
    return ADBLOCK_LISTS.filter((list) => this.state.enabled.includes(list.id)).map((list) => list.id)
  }

  /** Every rule from the enabled lists that has a compiled copy, concatenated. */
  rules(): CompiledRule[] {
    const out: CompiledRule[] = []
    for (const id of this.enabled()) {
      const cached = this.cache.get(id)
      if (cached !== undefined) out.push(...cached.rules)
    }
    return out
  }

  setEnabled(ids: readonly string[]): void {
    const known = new Set(ADBLOCK_LISTS.map((list) => list.id))
    const next = ADBLOCK_LISTS.filter((list) => ids.includes(list.id) && known.has(list.id)).map(
      (list) => list.id
    )
    if (next.join('\n') === this.state.enabled.join('\n')) return
    this.state = { enabled: next }
    writeJsonFileAtomic(join(this.dir, 'subscriptions.json'), this.state)
    this.onChange?.()
  }

  /**
   * Fetch the enabled lists that are missing or a day old (and any whose URL moved), compile them, then
   * report which ones failed. One refresh runs at a time; a second caller joins the first.
   */
  refresh(maxAgeMs: number = REFRESH_MS): Promise<string[]> {
    if (this.refreshing !== null) return this.refreshing
    this.refreshing = this.runRefresh(maxAgeMs).finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  private async runRefresh(maxAgeMs: number): Promise<string[]> {
    const now = this.now()
    const failed: string[] = []
    let changed = false
    for (const id of this.enabled()) {
      const list = ADBLOCK_LISTS.find((entry) => entry.id === id)
      if (list === undefined) continue
      const cached = this.cache.get(id)
      if (cached !== undefined && cached.url === list.url && now - cached.updated < maxAgeMs) continue
      try {
        const text = await this.fetchText(list.url)
        const compiled = await this.compile(text)
        const next: CachedList = { url: list.url, updated: now, ...compiled }
        writeJsonFileAtomic(join(this.dir, `${id}.json`), next)
        this.cache.set(id, next)
        changed = true
      } catch (error) {
        // The old copy (if any) keeps serving; the daily check tries again.
        console.warn(`[adblock] ${list.name}: refresh failed`, error)
        failed.push(id)
      }
    }
    this.failures = failed
    if (changed) this.onChange?.()
    return failed
  }

  report(): SubscriptionReport {
    const lists = ADBLOCK_LISTS.map((list) => {
      const cached = this.cache.get(list.id)
      return {
        id: list.id,
        name: list.name,
        url: list.url,
        enabled: this.state.enabled.includes(list.id),
        rules: cached?.rules.length ?? 0,
        invalid: cached?.invalid ?? 0,
        updated: cached?.updated ?? null
      }
    })
    const times = lists
      .filter((list) => list.enabled && list.updated !== null)
      .map((list) => list.updated as number)
    return {
      lists,
      updated: times.length === 0 ? null : Math.min(...times),
      failures: [...this.failures]
    }
  }
}

/** A list's text, fetched by main: no page, no session cookies, no blocker in between. */
const fetchList = async (url: string): Promise<string> => {
  const response = await net.fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  // A BOM at the start would make the first rule's `||` unreadable.
  return (await response.text()).replace(/^\uFEFF/, '')
}

/**
 * Compile in a worker of its own, once. `__dirname` is the built main directory, where the bundler puts
 * `adblock-worker.js`; the timeout exists because a worker that never answers must not hold the daily
 * refresh forever.
 */
const compileInWorker = (text: string): Promise<{ rules: CompiledRule[]; invalid: number }> => {
  const { promise, resolve, reject } = Promise.withResolvers<{ rules: CompiledRule[]; invalid: number }>()
  const worker = new Worker(join(__dirname, 'adblock-worker.js'))
  const timer = setTimeout(() => {
    void worker.terminate()
    reject(new Error('adblock worker timed out'))
  }, 120_000)
  timer.unref()
  worker.once('message', (reply: { rules?: CompiledRule[]; invalid?: number; error?: string }) => {
    clearTimeout(timer)
    void worker.terminate()
    if (reply.error !== undefined) reject(new Error(reply.error))
    else resolve({ rules: reply.rules ?? [], invalid: reply.invalid ?? 0 })
  })
  worker.once('error', (error) => {
    clearTimeout(timer)
    void worker.terminate()
    reject(error)
  })
  worker.postMessage({ text })
  return promise
}

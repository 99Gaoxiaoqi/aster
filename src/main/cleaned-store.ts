/**
 * Recently cleaned tabs (Arc's Archive): the tabs a Clear-tabs action closed, newest first, kept for
 * 30 days and restorable from the History page.
 *
 * The store is a plain JSON file in the user data folder. It is separate from the per-window closed
 * stack because the point is to survive the window that closed the tabs: the 30-second undo covers a
 * mis-click, this list covers "I cleaned that a week ago and need it back".
 */
import { randomUUID } from 'node:crypto'

import { readJsonFile, writeJsonFileAtomic } from './store-file'

export interface CleanedTab {
  id: string
  url: string
  title: string
  cleanedAt: number
}

export const CLEANED_KEEP_MS = 30 * 24 * 60 * 60_000
export const CLEANED_MAX = 500
const MAX_URL = 2048
const MAX_TITLE = 300

const asCleaned = (raw: unknown): CleanedTab | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const source = raw as Record<string, unknown>
  if (typeof source.id !== 'string' || source.id === '') return null
  if (typeof source.url !== 'string' || typeof source.title !== 'string') return null
  if (typeof source.cleanedAt !== 'number' || !Number.isFinite(source.cleanedAt)) return null
  const url = source.url.trim()
  if (url === '' || url.length > MAX_URL || !/^https?:\/\//i.test(url)) return null
  if (/[\u0000-\u001f]/.test(url)) return null
  const title = source.title.trim().slice(0, MAX_TITLE)
  return { id: source.id, url, title: title === '' ? url : title, cleanedAt: source.cleanedAt }
}

export const sanitizeCleaned = (raw: unknown): { tabs: CleanedTab[] } => {
  if (typeof raw !== 'object' || raw === null) return { tabs: [] }
  const list = (raw as { tabs?: unknown }).tabs
  if (!Array.isArray(list)) return { tabs: [] }
  const seen = new Set<string>()
  const tabs: CleanedTab[] = []
  for (const entry of list) {
    const tab = asCleaned(entry)
    if (tab === null || seen.has(tab.id)) continue
    seen.add(tab.id)
    tabs.push(tab)
    if (tabs.length >= CLEANED_MAX) break
  }
  return { tabs }
}

export class CleanedStore {
  private tabs: CleanedTab[]

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {
    const read = readJsonFile<{ tabs: CleanedTab[] }>(this.file, sanitizeCleaned, { tabs: [] })
    this.tabs = read.value.tabs
    this.prune()
  }

  /** Newest first, pruned to the retention window. */
  list(): CleanedTab[] {
    this.prune()
    return this.tabs.map((tab) => ({ ...tab }))
  }

  /** Add tabs that were just closed by a Clear action. Non-web urls are ignored. */
  add(entries: ReadonlyArray<{ url: string; title: string }>): CleanedTab[] {
    const at = this.now()
    const added: CleanedTab[] = []
    for (const entry of entries) {
      const url = entry.url.trim()
      if (url === '' || url.length > MAX_URL || !/^https?:\/\//i.test(url)) continue
      if (/[\u0000-\u001f]/.test(url)) continue
      const title = entry.title.trim().slice(0, MAX_TITLE)
      added.push({ id: randomUUID(), url, title: title === '' ? url : title, cleanedAt: at })
    }
    if (added.length === 0) return []
    this.tabs = [...added, ...this.tabs].slice(0, CLEANED_MAX)
    this.write()
    return added.map((tab) => ({ ...tab }))
  }

  remove(id: string): boolean {
    const next = this.tabs.filter((tab) => tab.id !== id)
    if (next.length === this.tabs.length) return false
    this.tabs = next
    this.write()
    return true
  }

  /** Take one tab out (used when its History row reopens it). */
  take(id: string): CleanedTab | null {
    const found = this.tabs.find((tab) => tab.id === id) ?? null
    if (found === null) return null
    this.tabs = this.tabs.filter((tab) => tab.id !== id)
    this.write()
    return { ...found }
  }

  clear(): void {
    if (this.tabs.length === 0) return
    this.tabs = []
    this.write()
  }

  private prune(): void {
    const cutoff = this.now() - CLEANED_KEEP_MS
    const kept = this.tabs.filter((tab) => tab.cleanedAt >= cutoff).slice(0, CLEANED_MAX)
    if (kept.length !== this.tabs.length) this.tabs = kept
  }

  private write(): void {
    writeJsonFileAtomic(this.file, { tabs: this.tabs })
  }
}

let active: CleanedStore | null = null

/** Point the process-wide store at the app's user-data file (called once during bootstrap). */
export const configureCleanedStore = (file: string): CleanedStore => {
  active = new CleanedStore(file)
  return active
}

export const cleanedStore = (): CleanedStore | null => active

export const resetCleanedStoreForTests = (): void => {
  active = null
}

/** Record tabs closed by a Clear action; a no-op when the store has not been configured yet. */
export const recordCleaned = (entries: ReadonlyArray<{ url: string; title: string }>): CleanedTab[] =>
  active?.add(entries) ?? []

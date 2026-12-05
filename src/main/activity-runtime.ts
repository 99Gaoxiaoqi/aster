/**
 * Activity's wiring: one object that owns the trace database, the recorder and
 * the observer, so `index.ts` has one lifecycle to start, stop and reload.
 *
 * The host is injected rather than imported: the recorder needs the browser's
 * front tab and page execution, and the observer needs the agent's background
 * model. Keeping both behind one small interface is what lets the recorder and
 * observer be tested without Electron.
 */

import {
  localDate,
  type ActivityDay,
  type ActivityNote,
  type ActivityOverview,
  type ActivityThread,
  type InterpretRequest,
  type InterpretResult
} from '../shared/activity'
import { ActivityDb } from './activity-db'
import { ActivityObserver } from './activity-observer'
import { ActivityRecorder, type NavigationEvent, type RecorderTab } from './activity-recorder'

const DAY = 24 * 3600_000
/** Days one overview page shows. */
const PAGE_DAYS = 7

export interface ActivityRuntimeHost {
  settings(): { excludedSites: readonly string[] }
  /** The active tab of a focused window, or null when the browser is not in front. */
  frontTab(): number | null
  tab(id: number): RecorderTab | null
  agentDriven(id: number): boolean
  idleSeconds(): number
  now?(): number
  execute(tabId: number, code: string): Promise<unknown>
  interpret(request: InterpretRequest): Promise<InterpretResult>
  locale(): string
  /** Something visible changed; a burst is one refresh. */
  changed(): void
}

const endOfDay = (ms: number): number => {
  const date = new Date(ms)
  date.setHours(24, 0, 0, 0)
  return date.getTime()
}

export class ActivityRuntime {
  readonly db: ActivityDb
  readonly recorder: ActivityRecorder
  readonly observer: ActivityObserver

  constructor(file: string, host: ActivityRuntimeHost) {
    this.db = new ActivityDb(file)
    this.recorder = new ActivityRecorder(
      this.db,
      {
        settings: () => host.settings(),
        frontTab: () => host.frontTab(),
        tab: (id) => host.tab(id),
        agentDriven: (id) => host.agentDriven(id),
        idleSeconds: () => host.idleSeconds(),
        now: () => host.now?.() ?? Date.now(),
        execute: (tabId, code) => host.execute(tabId, code)
      },
      (_blockId, queued) => {
        host.changed()
        if (queued) this.observer.kick()
      }
    )
    this.observer = new ActivityObserver(this.db, {
      interpret: (request) => host.interpret(request),
      locale: () => host.locale(),
      changed: () => host.changed()
    })
  }

  start(): void {
    this.recorder.start()
    this.observer.start()
  }

  stop(): void {
    this.recorder.stop()
    this.observer.stop()
    this.db.close()
  }

  /** A model choice changed: try the blocks that were waiting for one. */
  modelsChanged(): void {
    this.observer.modelsChanged()
  }

  retryFailed(): void {
    void this.observer.retryFailed()
  }

  suspend(): void {
    this.recorder.suspend()
  }

  /** Close the current block and let the observer read it. */
  flush(): void {
    this.recorder.flush()
  }

  opened(tab: RecorderTab): void {
    this.recorder.opened(tab)
  }

  closed(tabId: number): void {
    this.recorder.closed(tabId)
  }

  title(tabId: number, title: string): void {
    this.recorder.title(tabId, title)
  }

  domReady(tabId: number): void {
    this.recorder.domReady(tabId)
  }

  navigation(event: NavigationEvent): void {
    this.recorder.navigation(event)
  }

  overview(): ActivityOverview {
    const end = endOfDay(Date.now())
    const start = end - PAGE_DAYS * DAY
    const notes = this.db.notesBetween(start, end)
    const pending = this.db.pendingBlocks(start, end)
    const days = new Map<string, ActivityDay>()
    const day = (ms: number): ActivityDay => {
      const date = localDate(ms)
      const existing = days.get(date)
      if (existing !== undefined) return existing
      const created: ActivityDay = { date, notes: [], pending: [] }
      days.set(date, created)
      return created
    }
    for (const note of notes) day(note.startedAt).notes.push(note)
    for (const block of pending) {
      const visits = this.db.blockVisits(block.id).filter((visit) => visit.actor === 'user')
      if (visits.length === 0) continue
      day(block.startedAt).pending.push({
        blockId: block.id,
        startedAt: block.startedAt,
        endedAt: block.endedAt,
        state:
          block.state === 'queued'
            ? 'queued'
            : block.state === 'failed'
              ? 'failed'
              : block.state === 'open'
                ? 'open'
                : 'light',
        pages: this.db.pendingPages(block.id).slice(0, 6),
        visits: visits.length
      })
    }
    const oldest = this.db.oldestActivity()
    return {
      days: [...days.values()].sort((a, b) => b.date.localeCompare(a.date)),
      threads: this.db.threads(undefined, 20),
      observer: this.observer.status(),
      more: oldest !== null && oldest < start
    }
  }

  threads(): ActivityThread[] {
    return this.db.threads(undefined, 100)
  }

  notes(): ActivityNote[] {
    return this.db.recentNotes(100)
  }

  forgetSite(site: string): number {
    return this.db.forgetSite(site)
  }

  clear(): void {
    this.db.clear()
  }
}

/// <reference lib="dom" />

/**
 * The recorder: turns tab events into the trace the observer reads.
 *
 * It writes three things, and only while the user is actually at the browser:
 *   - a visit per page a tab shows, with how it was opened and which page it
 *     came from;
 *   - an action per search, selection, copy and form sent (where, never what
 *     was typed into a password field);
 *   - an active-time tick per page in front, so a glance and a read are not the
 *     same event.
 *
 * The gate is here, before anything is written: a private tab, an excluded site,
 * a sensitive page - nothing about it reaches the database. Recording that is
 * filtered on read is still a record on disk.
 *
 * The heavy parts run off the UI thread by construction: the database is
 * synchronous SQLite (fast enough for one row per event), page collection is
 * throttled to one harvest every 15 seconds, and the tick is a 5-second timer
 * that does a handful of integer writes.
 */

import { attention, WRITE_UP_SCORE } from './activity-attention'
import type { ActivityDb } from './activity-db'
import { hostOf, isExcluded, searchQuery } from './activity-filter'
import type { ActionKind, Actor, Transition } from '../shared/activity'

/** How often the page in front is looked at (active time, scroll, selections). */
const TICK_MS = 5_000
/** Away this long (no input, or no browser window in front) and the session is over. */
const IDLE_SESSION_MS = 20 * 60_000
/** A block (what the observer reads at once) is at most this long. */
const BLOCK_MS = 90 * 60_000
/** Idle this long and time stops counting as attention. */
const IDLE_ATTENTION_S = 60
/** Collected from the page in front this often. */
const HARVEST_MS = 15_000
const TEXT_CHARS = 500
/** The isolated world the page collector runs in; `index.ts` executes the scripts there. */
export const ACTIVITY_WORLD = 1017

export interface RecorderTab {
  id: number
  url: string
  title: string
  private: boolean
  agent: boolean
}

export interface RecorderHost {
  /** Sites the user excluded, read at the moment of the event. */
  settings(): { excludedSites: readonly string[] }
  /** The active tab of a focused window, or null when the browser is not in front. */
  frontTab(): number | null
  tab(id: number): RecorderTab | null
  agentDriven(id: number): boolean
  /** `powerMonitor.getSystemIdleTime()`, in seconds. */
  idleSeconds(): number
  now(): number
  execute(tabId: number, code: string): Promise<unknown>
}

export interface NavigationEvent {
  tabId: number
  url: string
  isSameDocument: boolean
  /** Whether the navigation came from the page (a click, a script) rather than the browser. */
  rendererInitiated: boolean
  index: number
  length: number
}

interface Track {
  tabId: number
  visitId: number | null
  url: string
  title: string
  first: boolean
  index: number
  length: number
  rendererInitiated: boolean
  blockId: number
  lastHarvest: number
  harvesting: boolean
}

interface HarvestPayload {
  scroll: number
  events: Array<{ k: 'copy' | 'select' | 'submit'; t: string; at: number }>
}

/** Installed in the page: scroll depth, selections, copies and forms sent. Serialized. */
function collector(): void {
  type State = { scroll: number; events: Array<{ k: string; t: string; at: number }>; last?: string }
  const page = window as unknown as { __asterActivity?: State }
  if (page.__asterActivity !== undefined) return
  const state: State = (page.__asterActivity = { scroll: 0, events: [] })
  const selection = (): string =>
    String(window.getSelection?.() ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, TEXT_CHARS)

  addEventListener(
    'scroll',
    () => {
      const root = document.documentElement
      const max = Math.max(1, root.scrollHeight - innerHeight)
      state.scroll = Math.max(state.scroll, Math.min(100, Math.round((scrollY / max) * 100)))
    },
    { passive: true, capture: true }
  )
  document.addEventListener(
    'copy',
    () => {
      const text = selection()
      if (text !== '') state.events.push({ k: 'copy', t: text, at: Date.now() })
    },
    true
  )
  document.addEventListener(
    'mouseup',
    () => {
      setTimeout(() => {
        const text = selection()
        if (text.length >= 15 && text !== state.last) {
          state.last = text
          state.events.push({ k: 'select', t: text, at: Date.now() })
        }
      }, 0)
    },
    true
  )
  document.addEventListener(
    'submit',
    (event) => {
      const form = event.target as HTMLFormElement | null
      // Sign-ins are not recorded at all, not even the fact that one was sent.
      if (form === null || form.querySelector('input[type="password"]') !== null) return
      let host = location.hostname
      try {
        host = new URL(form.action || location.href).hostname
      } catch {
        /* keep the page's host */
      }
      state.events.push({ k: 'submit', t: host, at: Date.now() })
    },
    true
  )
}

/** What the collector gathered since the last call, then forgets. Serialized. */
function harvest(): unknown {
  const page = window as unknown as {
    __asterActivity?: { scroll: number; events: Array<{ k: string; t: string; at: number }> }
  }
  const state = page.__asterActivity
  if (state === undefined) return null
  const out = { scroll: state.scroll, events: state.events.splice(0) }
  return out
}

const COLLECTOR_INSTALL = `(${collector.toString()})()`
const HARVEST = `(${harvest.toString()})()`

const clip = (text: string, max = TEXT_CHARS): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

const withoutHash = (url: string): string => url.replace(/#.*$/, '')

/** Only the query or hash moved, on the same path: the document is the same document. */
const sameDocumentPage = (before: string, after: string): boolean => {
  try {
    const a = new URL(before)
    const b = new URL(after)
    return a.origin === b.origin && a.pathname === b.pathname && searchQuery(after) === null
  } catch {
    return false
  }
}

/** A harvest answer is untrusted (it crossed a process boundary): check the shape once, here. */
const asHarvest = (value: unknown): HarvestPayload | null => {
  if (value === null || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const scroll = typeof source['scroll'] === 'number' && Number.isFinite(source['scroll'])
    ? Math.max(0, Math.min(100, Math.round(source['scroll'])))
    : 0
  const raw = Array.isArray(source['events']) ? source['events'] : []
  const events: HarvestPayload['events'] = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const event = entry as Record<string, unknown>
    const kind = event['k']
    if (kind !== 'copy' && kind !== 'select' && kind !== 'submit') continue
    const text = typeof event['t'] === 'string' ? clip(event['t']) : ''
    const at = typeof event['at'] === 'number' && Number.isFinite(event['at']) ? event['at'] : 0
    events.push({ k: kind, t: text, at })
  }
  return { scroll, events }
}

export class ActivityRecorder {
  private readonly tracks = new Map<number, Track>()
  private sessionId: number | null = null
  private block: { id: number; startedAt: number } | null = null
  private lastActiveAt = 0
  private timer: NodeJS.Timeout | null = null
  private stopped = false
  /** The harvest in flight, so `stop` and tests can wait for the write it owns. */
  private harvestTask: Promise<void> = Promise.resolve()

  constructor(
    private readonly db: ActivityDb,
    private readonly host: RecorderHost,
    /** A block is over; `queued` means it scored enough attention for the observer. */
    private readonly onBlockClosed: (blockId: number, queued: boolean) => void
  ) {}

  start(): void {
    this.recover()
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.timer.unref()
  }

  /** Blocks left open when the process last quit are over; call once before the timer. */
  recover(): void {
    for (const block of this.db.blocksIn(['open'])) this.closeBlock(block.id)
  }

  stop(): void {
    this.stopped = true
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    for (const track of this.tracks.values()) this.endVisit(track)
    this.tracks.clear()
    this.endSession()
  }

  /** The system suspends or locks: the session is over, not paused. */
  suspend(): void {
    this.endSession()
  }

  /** End the open block now (the Activity page's Summarise now), so the observer can read it. */
  flush(): void {
    this.endSession()
  }

  opened(tab: RecorderTab): void {
    this.tracks.set(tab.id, {
      tabId: tab.id,
      visitId: null,
      url: tab.url,
      title: tab.title,
      first: true,
      index: -1,
      length: 0,
      rendererInitiated: false,
      blockId: 0,
      lastHarvest: 0,
      harvesting: false
    })
  }

  closed(tabId: number): void {
    const track = this.tracks.get(tabId)
    if (track === undefined) return
    this.endVisit(track)
    this.tracks.delete(tabId)
  }

  title(tabId: number, title: string): void {
    const track = this.tracks.get(tabId)
    if (track === undefined) return
    track.title = title
    if (track.visitId !== null) this.db.updateVisit(track.visitId, { title: clip(title, 300) })
  }

  navigation(event: NavigationEvent): void {
    const track = this.ensureTrack(event.tabId)
    if (track === null) return
    const now = this.host.now()
    const before = { url: track.url, index: track.index, length: track.length, visitId: track.visitId }

    // A reload, or a hash that says nothing about the page: not a second visit. The
    // first navigation is the exception: a tab opened directly at its url reports
    // the same address, and skipping it would record a visit for no page at all.
    if (!track.first && withoutHash(event.url) === withoutHash(before.url)) return
    if (event.isSameDocument && sameDocumentPage(before.url, event.url)) {
      track.url = event.url
      if (track.visitId !== null) this.db.updateVisit(track.visitId, { url: event.url })
      return
    }

    const transition: Transition = track.first
      ? 'typed'
      : before.length === event.length && before.index !== event.index
        ? 'back_forward'
        : event.isSameDocument || track.rendererInitiated
          ? 'link'
          : 'typed'
    const parent = track.first ? null : transition === 'typed' ? null : before.visitId
    track.first = false
    track.rendererInitiated = false
    track.index = event.index
    track.length = event.length
    this.endVisit(track)
    track.url = event.url

    const tab = this.host.tab(event.tabId)
    if (tab === null || tab.private) return
    const excludedSites = this.host.settings().excludedSites
    if (isExcluded(event.url, excludedSites)) return
    const actor: Actor = this.host.agentDriven(event.tabId) ? 'agent' : 'user'
    const position = this.current(now, actor === 'user')
    const visitId = this.db.addVisit({
      sessionId: position.session,
      blockId: position.block,
      tabId: event.tabId,
      url: event.url,
      host: hostOf(event.url),
      title: clip(track.title === event.url ? '' : track.title, 300),
      transition,
      actor,
      parentId: parent,
      startedAt: now
    })
    if (visitId === 0) return
    track.visitId = visitId
    track.blockId = position.block
    const query = searchQuery(event.url)
    if (query !== null) {
      this.db.addAction({
        visitId,
        blockId: position.block,
        at: now,
        kind: 'search',
        actor,
        text: clip(query)
      })
    }
  }

  /** A page's document is ready: install the collector for this document. */
  domReady(tabId: number): void {
    const track = this.tracks.get(tabId)
    if (track === undefined || track.visitId === null) return
    void this.host.execute(tabId, COLLECTOR_INSTALL).catch(() => undefined)
  }

  /** One action unrelated to a page event (a bookmark, a download). */
  action(kind: ActionKind, text: string, tabId: number | null, url?: string): void {
    if (url !== undefined && isExcluded(url, this.host.settings().excludedSites)) return
    const position = this.current(this.host.now(), true)
    const track = tabId === null ? undefined : this.tracks.get(tabId)
    this.db.addAction({
      visitId: track?.visitId ?? null,
      blockId: position.block,
      at: this.host.now(),
      kind,
      actor: 'user',
      text: clip(text)
    })
  }

  /** Every TICK_MS: attention to the page in front, the session's clock. */
  tick(): void {
    if (this.stopped) return
    const now = this.host.now()
    if (this.sessionId !== null && now - this.lastActiveAt >= IDLE_SESSION_MS) this.endSession()
    const front = this.host.frontTab()
    if (front === null) return
    if (this.host.idleSeconds() >= IDLE_ATTENTION_S) return
    const track = this.tracks.get(front)
    if (track === undefined) return
    if (track.visitId === null && !this.startResumedVisit(track, now)) return
    if (track.visitId === null) return
    this.current(now, true)
    this.db.updateVisit(track.visitId, { activeMs: TICK_MS })
    if (now - track.lastHarvest >= HARVEST_MS && !track.harvesting) {
      this.harvestTask = this.harvestPage(track)
    }
  }

  /** Wait for the harvest in flight. Used by stop and by tests; the timer path does not need it. */
  async settle(): Promise<void> {
    await this.harvestTask
  }

  private ensureTrack(tabId: number): Track | null {
    const existing = this.tracks.get(tabId)
    if (existing !== undefined) return existing
    const tab = this.host.tab(tabId)
    if (tab === null) return null
    this.opened(tab)
    return this.tracks.get(tabId) ?? null
  }

  private endVisit(track: Track): void {
    if (track.visitId === null) return
    this.db.updateVisit(track.visitId, { endedAt: this.host.now() })
    track.visitId = null
  }

  /** The session and block now; a block past BLOCK_MS makes way for the next. */
  private current(now: number, user: boolean): { session: number; block: number } {
    if (this.sessionId === null) {
      this.sessionId = this.db.startSession(now)
      this.lastActiveAt = now
    }
    if (this.block !== null && now - this.block.startedAt >= BLOCK_MS) this.closeBlock(this.block.id)
    if (this.block === null) {
      this.block = { id: this.db.addBlock(this.sessionId, now), startedAt: now }
    }
    if (user) {
      this.lastActiveAt = now
      this.db.touchSession(this.sessionId, now)
    }
    this.db.touchBlock(this.block.id, now)
    return { session: this.sessionId, block: this.block.id }
  }

  private endSession(): void {
    if (this.block !== null) this.closeBlock(this.block.id)
    // Attention after the break belongs to the next block, not to this one: a visit left open
    // would keep adding active time to a block that is already closed and may already be read.
    for (const track of this.tracks.values()) this.endVisit(track)
    this.sessionId = null
    this.block = null
  }

  /**
   * A page that was in front when a session ended is still in front now: its attention resumes
   * as a new visit, so the next block has a page to count instead of silently losing the reading.
   */
  private startResumedVisit(track: Track, now: number): boolean {
    const tab = this.host.tab(track.tabId)
    if (tab === null || tab.private) return false
    if (isExcluded(tab.url, this.host.settings().excludedSites)) return false
    const actor: Actor = this.host.agentDriven(track.tabId) ? 'agent' : 'user'
    const position = this.current(now, actor === 'user')
    const visitId = this.db.addVisit({
      sessionId: position.session,
      blockId: position.block,
      tabId: track.tabId,
      url: tab.url,
      host: hostOf(tab.url),
      title: clip(tab.title === tab.url ? '' : tab.title, 300),
      transition: 'resumed',
      actor,
      parentId: null,
      startedAt: now
    })
    if (visitId === 0) return false
    track.visitId = visitId
    track.blockId = position.block
    track.url = tab.url
    track.title = tab.title
    track.first = false
    return true
  }

  /** A block is over: queued when the user gave it enough attention, light otherwise. */
  private closeBlock(id: number): void {
    if (this.block?.id === id) this.block = null
    const visits = this.db.blockVisits(id)
    const actions = this.db.blockActions(id)
    if (visits.length === 0 && actions.length === 0) {
      this.db.setBlockState(id, 'light')
      return
    }
    const queued =
      visits.some((visit) => visit.actor === 'user') &&
      attention(visits, actions.map((action) => action.kind)) >= WRITE_UP_SCORE
    this.db.setBlockState(id, queued ? 'queued' : 'light')
    this.db.prune()
    this.onBlockClosed(id, queued)
  }

  private async harvestPage(track: Track): Promise<void> {
    const visitId = track.visitId
    const blockId = track.blockId
    if (visitId === null) return
    track.lastHarvest = this.host.now()
    track.harvesting = true
    try {
      const got = asHarvest(await this.host.execute(track.tabId, HARVEST))
      if (got === null || this.stopped) return
      if (got.scroll > 0) this.db.updateVisit(visitId, { scroll: got.scroll })
      for (const event of got.events.slice(-20)) {
        this.db.addAction({
          visitId,
          blockId,
          at: event.at === 0 ? this.host.now() : event.at,
          kind: event.k,
          actor: 'user',
          text: clip(event.t)
        })
      }
    } catch {
      /* a page that went away mid-harvest has nothing to add */
    } finally {
      track.harvesting = false
    }
  }
}

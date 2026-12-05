/**
 * Activity's data model: the trace the recorder writes, and the notes and
 * threads the observer writes from it.
 *
 * The trace is facts only. A visit is one page in front of the user; an action
 * is something they did on it (a search, a selection, a copied line). None of
 * it goes through a model, and none of it is shown until someone opens the
 * Activity page.
 *
 * Everything here is plain data so both the main process and the generated
 * page can share the shapes without importing Electron.
 */

export type Actor = 'user' | 'agent'

/** How a visit started, inferred from the navigation and the tab's history. */
export type Transition = 'typed' | 'link' | 'new_tab' | 'back_forward' | 'restored' | 'resumed'

/** The actions a block's attention score counts, plus the ones the trace keeps for context. */
export type ActionKind =
  | 'search'
  | 'select'
  | 'copy'
  | 'submit'
  | 'download'
  | 'bookmark'
  | 'agent_prompt'

export interface ActivityVisit {
  id: number
  url: string
  host: string
  title: string
  transition: Transition
  actor: Actor
  parentId: number | null
  startedAt: number
  endedAt: number | null
  /** Time this page was in front of the user, in milliseconds. */
  activeMs: number
  /** Furthest scroll seen on the page, 0–100. */
  scroll: number
}

export interface ActivityAction {
  id: number
  visitId: number | null
  at: number
  kind: ActionKind
  actor: Actor
  text: string
}

export type NoteStatus = 'done' | 'ongoing' | 'abandoned'

/** One page a note rests on, copied from the trace so it outlives retention. */
export interface NotePage {
  visitId: number
  url: string
  title: string
  at: number
}

/** One piece of work the observer recognised in a block. */
export interface ActivityNote {
  id: number
  blockId: number
  model: string
  goal: string
  summary: string
  status: NoteStatus
  pages: NotePage[]
  threadId: number | null
  startedAt: number
  endedAt: number
  /** Sites the note covers, most time first. */
  hosts: string[]
  withAgent: boolean
  createdAt: number
}

export type ThreadStatus = 'ongoing' | 'done' | 'shelved'

/** Something the user keeps coming back to, across blocks and days. */
export interface ActivityThread {
  id: number
  title: string
  status: ThreadStatus
  /** Where it stands now, one sentence. */
  progress: string
  createdAt: number
  lastActiveAt: number
  noteCount: number
}

/** A block that is finished but not written up yet, or that failed. */
export interface PendingBlock {
  blockId: number
  startedAt: number
  endedAt: number
  state: 'open' | 'queued' | 'light' | 'waiting' | 'failed'
  pages: Array<{ title: string; host: string; url: string; ms: number }>
  visits: number
}

/** One day of the overview. */
export interface ActivityDay {
  /** Local date, YYYY-MM-DD. */
  date: string
  notes: ActivityNote[]
  pending: PendingBlock[]
}

export type ObserverState = 'idle' | 'working' | 'failed'

export interface ObserverStatus {
  state: ObserverState
  /** The model that wrote the last successful note. */
  model: string | null
  /** Blocks waiting for a write-up, including a failed block before its next try. */
  queued: number
  /** Blocks that failed every try; Try again puts them back in the queue. */
  failed: number
  /** The model's own words for why the last write-up failed, until one succeeds. */
  error: string | null
}

export interface ActivityOverview {
  days: ActivityDay[]
  threads: ActivityThread[]
  observer: ObserverStatus
  /** True when an entry exists before the window the page shows. */
  more: boolean
}

/** A request for one model turn, sent to the agent process that owns the runners. */
export interface InterpretRequest {
  system: string
  prompt: string
  maxTokens: number
}

export interface InterpretResult {
  text: string
  /** The engine model that answered. */
  model: string
}

/** Local date of a time, YYYY-MM-DD. */
export function localDate(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

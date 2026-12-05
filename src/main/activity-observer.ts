/**
 * The observer: asks the background model to read a finished block of the trace
 * and write down what the user was doing.
 *
 * One model call per block. The answer is read leniently (a code fence or a
 * sentence around the JSON is fine) but each note has to cite pages that exist
 * in the block, or it is dropped: a note the user cannot trace back to a page is
 * a guess, not a record.
 *
 * Failure is kept, not swallowed. The model's own sentence goes into the store
 * and comes back through `status().error`, so the Activity page can say why the
 * summary is missing and offer Try again. A failed block is retried with a
 * backoff, so a provider outage does not need anyone to press anything.
 */

import type {
  ActionKind,
  ActivityAction,
  ActivityThread,
  ActivityVisit,
  InterpretRequest,
  InterpretResult,
  NotePage,
  NoteStatus,
  ObserverStatus,
  ThreadStatus
} from '../shared/activity'
import type { ActivityDb, BlockRow, NoteInput } from './activity-db'

const MAX_ATTEMPTS = 3
/** A failed block waits this long before its next try, doubling per attempt. */
const RETRY_MS = 10 * 60_000
/** Pages listed for one block at most; the briefest go first when there are more. */
const MAX_PAGES = 120
const MAX_OUTPUT = 2_000
/** The failure reason is one sentence, not a transcript. */
const MAX_REASON = 400
const ERROR_KEY = 'observer.error'

export interface ObserverHost {
  interpret(request: InterpretRequest): Promise<InterpretResult>
  /** The language the notes are written in, from the app's locale. */
  locale(): string
  /** Notes or threads changed (the Activity page may want to refresh). */
  changed(): void
}

export interface ParsedNote {
  pages: number[]
  goal: string
  summary: string
  status: NoteStatus
  thread:
    | { id: number; progress: string; done?: boolean }
    | { new: string; progress: string; done?: boolean }
    | null
}

const SYSTEM = (locale: string): string =>
  [
    'You read a block of browsing history from a web browser and write down what the person was doing.',
    '',
    `Write in the language of the locale ${locale}.`,
    '',
    'Find the pieces of work in the block: pages that served one purpose (comparing options, debugging, reading about a topic, planning something). Pages can belong together even when they are far apart in time or on different sites. Leave out casual browsing unless it clearly mattered. Zero notes is a fine answer.',
    '',
    'For each piece write a note:',
    '- "pages": the numbers of its pages from the list.',
    '- "goal": a short concrete title, at most about 8 words.',
    '- "summary": 1–3 sentences on what was looked at, what was found or decided, and what is left.',
    '- "status": "done", "ongoing", or "abandoned".',
    '- "thread": the ongoing thing it belongs to, if any: {"id": an open thread id, "progress": "where it stands now"} or {"new": "a short title", "progress": "one sentence"}. Add "done": true when the thread is finished. Most notes have null.',
    '',
    'Pages marked [agent] were opened by the browser agent, not by the person: they show what the agent did, not what the person is interested in.',
    'Never infer or write down sensitive traits (health, religion, sexuality, politics, finances); describe the task, not the person.',
    '',
    'Answer with JSON only: {"notes": [ ... ]}'
  ].join('\n')

const pad = (value: number): string => String(value).padStart(2, '0')

const clock = (ms: number): string => {
  const date = new Date(ms)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const duration = (ms: number): string => {
  const seconds = Math.round(ms / 1000)
  return seconds < 60
    ? `${seconds}s`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)}m${pad(seconds % 60)}s`
      : `${Math.floor(seconds / 3600)}h${Math.floor((seconds % 3600) / 60)}m`
}

const ACTION_LABEL: Partial<Record<ActionKind, string>> = {
  search: 'searched',
  select: 'selected',
  copy: 'copied',
  submit: 'sent a form to',
  download: 'downloaded',
  bookmark: 'bookmarked',
  agent_prompt: 'asked the agent'
}

const reasonOf = (error: unknown): string => {
  const text = (error instanceof Error ? error.message : String(error)).trim().replace(/\s+/g, ' ')
  return text.length > MAX_REASON ? `${text.slice(0, MAX_REASON)}…` : text
}

const str = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

/** The observer's answer, read leniently; null only when there is no JSON object at all. */
export function parseNotes(text: string): ParsedNote[] | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let raw: unknown
  try {
    raw = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object') return null
  const list = (raw as Record<string, unknown>)['notes']
  if (!Array.isArray(list)) return null
  const notes: ParsedNote[] = []
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object') continue
    const source = entry as Record<string, unknown>
    const pages = Array.isArray(source['pages'])
      ? source['pages'].map(Number).filter((value) => Number.isInteger(value) && value > 0)
      : []
    const status = (['done', 'ongoing', 'abandoned'] as const).find((value) => value === source['status']) ?? 'done'
    const threadSource = source['thread']
    let thread: ParsedNote['thread'] = null
    if (threadSource !== null && typeof threadSource === 'object') {
      const source2 = threadSource as Record<string, unknown>
      const progress = str(source2['progress'], 300)
      const done = source2['done'] === true
      if (typeof source2['id'] === 'number' && Number.isInteger(source2['id'])) {
        thread = { id: source2['id'], progress, ...(done ? { done } : {}) }
      } else {
        const title = str(source2['new'], 80)
        if (title !== '') thread = { new: title, progress, ...(done ? { done } : {}) }
      }
    }
    notes.push({
      pages,
      goal: str(source['goal'], 120),
      summary: str(source['summary'], 800),
      status,
      thread
    })
  }
  return notes
}

/** The block's pages to list: all, or the most attended to (and any with actions) when too many. */
const pickPages = (visits: ActivityVisit[], actions: ActivityAction[]): ActivityVisit[] => {
  if (visits.length <= MAX_PAGES) return visits
  const acted = new Set(actions.map((action) => action.visitId))
  const keep = new Set(
    [...visits]
      .sort(
        (a, b) =>
          Number(acted.has(b.id)) - Number(acted.has(a.id)) || b.activeMs - a.activeMs
      )
      .slice(0, MAX_PAGES)
      .map((visit) => visit.id)
  )
  return visits.filter((visit) => keep.has(visit.id))
}

export class ActivityObserver {
  private busy = false
  private timer: NodeJS.Timeout | null = null
  private lastModel: string | null = null

  constructor(
    private readonly db: ActivityDb,
    private readonly host: ObserverHost
  ) {}

  start(): void {
    this.timer = setInterval(() => this.kick(), 10 * 60_000)
    this.timer.unref()
    this.kick()
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
  }

  /** Blocks it gave up on, tried again (the page's Try again). */
  retryFailed(): Promise<void> {
    this.db.retryFailedBlocks()
    return this.kick()
  }

  /** A model may have been configured or changed: try now rather than at the next interval. */
  modelsChanged(): void {
    this.kick()
  }

  status(): ObserverStatus {
    return {
      state: this.busy ? 'working' : this.db.meta(ERROR_KEY) !== '' ? 'failed' : 'idle',
      model: this.lastModel,
      queued: this.db.countBlocksToWrite(MAX_ATTEMPTS),
      failed: this.db.countFailedBlocks(MAX_ATTEMPTS),
      error: this.db.meta(ERROR_KEY) === '' ? null : this.db.meta(ERROR_KEY)
    }
  }

  /** Write what is waiting now. Returns when this pass is over; callers may ignore the promise. */
  kick(): Promise<void> {
    if (this.busy) return Promise.resolve()
    return this.drain()
  }

  private async drain(): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.host.changed()
    try {
      for (;;) {
        const block = this.db.nextBlockToWrite(MAX_ATTEMPTS, Date.now())
        if (block === undefined) break
        try {
          await this.write(block)
          if (this.db.meta(ERROR_KEY) !== '') this.db.setMeta(ERROR_KEY, '')
        } catch (error) {
          const reason = reasonOf(error)
          this.db.setMeta(ERROR_KEY, reason)
          const attempts = block.attempts + 1
          this.db.setBlockState(block.id, 'failed', {
            attempts,
            retryAt: Date.now() + RETRY_MS * 2 ** Math.max(0, attempts - 1)
          })
          // One failure is enough for this pass: a provider that is down will also fail the next
          // block, and a loop that burned the whole queue would turn an outage into a wall of errors.
          break
        }
        this.host.changed()
      }
    } finally {
      this.busy = false
      this.host.changed()
    }
  }

  private async write(block: BlockRow): Promise<void> {
    const visits = this.db.blockVisits(block.id)
    const actions = this.db.blockActions(block.id)
    if (visits.length === 0) {
      this.db.setBlockState(block.id, 'light')
      return
    }
    const listed = pickPages(visits, actions)
    const threads = this.db.threads(['ongoing', 'shelved'], 25)
    const prompt = this.prompt(block, listed, visits.length, actions, threads)
    const result = await this.host.interpret({
      system: SYSTEM(this.host.locale()),
      prompt,
      maxTokens: MAX_OUTPUT
    })
    this.lastModel = result.model
    const parsed = parseNotes(result.text)
    if (parsed === null) {
      throw new Error(`模型返回的不是 JSON：${result.text.slice(0, 200)}`)
    }

    const now = Date.now()
    const byNumber = new Map(listed.map((visit, index) => [index + 1, visit]))
    const open = new Map(threads.map((thread) => [thread.id, thread]))
    const notes: NoteInput[] = []
    for (const note of parsed) {
      const pages = [...new Set(note.pages)]
        .map((number) => byNumber.get(number))
        .filter((visit): visit is ActivityVisit => visit !== undefined)
        .sort((a, b) => a.startedAt - b.startedAt)
      if (pages.length === 0 || note.goal === '') continue
      const startedAt = pages[0]?.startedAt ?? block.startedAt
      const endedAt = Math.max(...pages.map((page) => page.endedAt ?? page.startedAt))
      const hostMs = new Map<string, number>()
      for (const page of pages) {
        hostMs.set(page.host, (hostMs.get(page.host) ?? 0) + Math.max(1, page.activeMs))
      }
      const agentInRange = actions.some(
        (action) =>
          action.actor === 'agent' &&
          action.at >= startedAt - 60_000 &&
          action.at <= endedAt + 60_000
      )
      notes.push({
        model: result.model,
        goal: note.goal,
        summary: note.summary,
        status: note.status,
        pages: pages.map(
          (page): NotePage => ({
            visitId: page.id,
            url: page.url,
            title: page.title === '' ? page.url : page.title,
            at: page.startedAt
          })
        ),
        threadId: this.thread(note.thread, open, endedAt, now),
        startedAt,
        endedAt,
        hosts: [...hostMs.entries()].sort((a, b) => b[1] - a[1]).map(([host]) => host),
        withAgent: agentInRange || pages.some((page) => page.actor === 'agent')
      })
    }
    this.db.writeNotes(block.id, notes, now)
    this.db.setBlockState(block.id, 'done')
  }

  /** The thread a note goes on: an open one moved on, or a new one. */
  private thread(
    thread: ParsedNote['thread'],
    open: Map<number, ActivityThread>,
    at: number,
    now: number
  ): number | null {
    if (thread === null) return null
    if ('id' in thread) {
      const existing = open.get(thread.id)
      if (existing === undefined) return null
      const status: ThreadStatus = thread.done === true ? 'done' : 'ongoing'
      this.db.updateThread(existing.id, {
        status,
        lastActiveAt: at,
        ...(thread.progress === '' ? {} : { progress: thread.progress })
      })
      return existing.id
    }
    const id = this.db.addThread({ title: thread.new, progress: thread.progress, at: Math.min(at, now) })
    if (id === 0) return null
    if (thread.done === true) this.db.updateThread(id, { status: 'done' })
    const created = this.db.thread(id)
    if (created !== undefined) open.set(id, created)
    return id
  }

  private prompt(
    block: BlockRow,
    pages: ActivityVisit[],
    total: number,
    actions: ActivityAction[],
    threads: ActivityThread[]
  ): string {
    const number = new Map(pages.map((visit, index) => [visit.id, index + 1]))
    const day = new Date(block.startedAt).toDateString()
    const out: string[] = []
    out.push('Open threads (id · title · where it stands):')
    out.push(
      threads.length === 0
        ? '(none)'
        : threads
            .map(
              (thread) =>
                `- ${thread.id} · ${thread.title} · ${thread.progress === '' ? '—' : thread.progress}${thread.status === 'shelved' ? ' (set aside)' : ''}`
            )
            .join('\n')
    )
    const recent = this.db.recentNotes(8).filter((note) => note.blockId !== block.id)
    if (recent.length > 0) {
      out.push('', 'Earlier notes (for context):')
      for (const note of recent) out.push(`- ${clock(note.startedAt)} ${note.goal}`)
    }
    out.push('', `Block: ${day}, ${clock(block.startedAt)}–${clock(block.endedAt)}`)
    out.push(
      `Pages (#n; how it was opened; ← the page it came from; time in front of the user; scrolled):` +
        (total > pages.length ? ` — ${total - pages.length} brief pages left out` : '')
    )
    const byVisit = new Map<number, ActivityAction[]>()
    const loose: ActivityAction[] = []
    for (const action of actions) {
      if (action.visitId !== null && number.has(action.visitId)) {
        byVisit.set(action.visitId, [...(byVisit.get(action.visitId) ?? []), action])
      } else if (action.visitId === null) {
        loose.push(action)
      }
    }
    const events: Array<{ at: number; line: string }> = []
    for (const page of pages) {
      const from = page.parentId !== null && number.has(page.parentId) ? ` ← #${number.get(page.parentId)}` : ''
      const how = page.transition === 'link' ? '' : ` ${page.transition.replace('_', '/')}`
      const who = page.actor === 'agent' ? ' [agent]' : ''
      const time =
        page.actor === 'user'
          ? ` · ${duration(page.activeMs)}${page.scroll >= 10 ? ` · ${page.scroll}%` : ''}`
          : ''
      const lines = [
        `#${number.get(page.id)} ${clock(page.startedAt)}${how}${from}${who} ${page.host} — ${page.title === '' ? page.url : page.title}${time}`
      ]
      for (const action of byVisit.get(page.id) ?? []) {
        lines.push(`   ${ACTION_LABEL[action.kind] ?? action.kind}: ${action.kind === 'search' ? action.text : `"${action.text}"`}`)
      }
      events.push({ at: page.startedAt, line: lines.join('\n') })
    }
    for (const action of loose) {
      events.push({
        at: action.at,
        line: `${clock(action.at)} ${action.actor === 'agent' ? 'the agent' : 'the user'} ${ACTION_LABEL[action.kind] ?? action.kind}: ${action.text}`
      })
    }
    out.push(...events.sort((a, b) => a.at - b.at).map((event) => event.line))
    return out.join('\n')
  }
}

/**
 * The agent's two system notifications.
 *
 * **Needs you**: a permission card appeared on a page the agent is working in. **Done**: a reply that
 * ran for at least twenty seconds finished. Both are suppressed while the window concerned is in
 * front - a notification for something already on screen is noise - and one permission card replaces
 * the last, so a run that asks twice does not leave two notes.
 *
 * A note never carries an Allow button. The answer belongs on the card, which shows the whole request;
 * a notification that could approve it would ask someone to say yes to a summary.
 */
import { Notification } from 'electron'
import type { BrowserWindow } from 'electron'

import { finishedWanted, needsYouWanted } from '../shared/agent-attention'

export interface AttentionCopy {
  needsYou: (site: string) => string
  finished: (task: string) => string
}

export class AgentNotifications {
  private readonly waiting = new Map<number, Notification>()
  private done: Notification | null = null

  constructor(
    private readonly copy: () => AttentionCopy,
    /** Settings' switch; there is no UI for it yet, so it is on unless a future setting says otherwise. */
    private readonly enabled: () => boolean = () => true
  ) {}

  /**
   * A tab came to need the person (`on`), or no longer does. `show` is the click's whole job: bring
   * the window, tab and card forward - never answer the card.
   */
  needsYou(input: {
    tabId: number
    window: BrowserWindow
    site: string
    body: string
    on: boolean
    show: () => void
  }): void {
    const existing = this.waiting.get(input.tabId)
    if (!input.on) {
      existing?.close()
      this.waiting.delete(input.tabId)
      return
    }
    if (!this.can(input.window)) return
    existing?.close()
    const note = new Notification({
      title: this.copy().needsYou(input.site),
      body: input.body
    })
    note.on('click', input.show)
    note.on('close', () => {
      if (this.waiting.get(input.tabId) === note) this.waiting.delete(input.tabId)
    })
    watch(note)
    this.waiting.set(input.tabId, note)
    note.show()
  }

  /** A reply finished; notify only if it took a while and the window is in the background. */
  finished(input: {
    ms: number
    window: BrowserWindow
    task: string
    body: string
    show: () => void
  }): void {
    if (!finishedWanted({ ms: input.ms, supported: this.supported(), enabled: this.enabled(), focused: input.window.isFocused() })) {
      return
    }
    this.done?.close()
    const note = new Notification({ title: this.copy().finished(input.task), body: input.body })
    note.on('click', input.show)
    note.on('close', () => {
      if (this.done === note) this.done = null
    })
    watch(note)
    this.done = note
    note.show()
  }

  /** The window closed: any note about its cards is no longer actionable. */
  discard(tabId: number): void {
    this.waiting.get(tabId)?.close()
    this.waiting.delete(tabId)
  }

  private can(window: BrowserWindow): boolean {
    return (
      needsYouWanted({ supported: this.supported(), enabled: this.enabled(), focused: window.isFocused() }) &&
      !window.isDestroyed()
    )
  }

  private supported(): boolean {
    return Notification.isSupported()
  }
}

/** A refused notification is worth a line in the log; a shown one too, in development. */
function watch(note: Notification): void {
  note.on('failed', (_event, error) => console.warn(`Agent notification failed (${note.title}): ${error}`))
  if (process.env.NODE_ENV === 'development') note.on('show', () => console.log(`[agent] notification: ${note.title} — ${note.body}`))
}

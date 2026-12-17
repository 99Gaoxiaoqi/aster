/**
 * Native dialogs (`alert`, `confirm`, `prompt`, `beforeunload`) seen on a tab, and never answered.
 *
 * A JavaScript dialog stops the renderer: no script runs, no click lands, nothing paints. So the honest
 * report is not "nothing happened" but "a dialog is open, here is its text, and the page is waiting for
 * the person". This module therefore records `Page.javascriptDialogOpening` and `javascriptDialogClosed`
 * and never calls `Page.handleJavaScriptDialog` - a bot that dismisses a confirm box has just decided,
 * on the person's behalf, the very thing the page asked them to decide (design §3.7①).
 *
 * The events arrive through the same `webContents.debugger` the network collector uses: an already
 * attached debugger accepts another `message` listener, and `Page.enable` is independent of
 * `Network.enable`. So this module attaches only when nobody has, which keeps it from fighting #63's
 * collector and keeps both working with DevTools open (measured: they coexist in both orders).
 *
 * Every answer keeps the two counts apart. `opened` is how many dialogs were seen - the record. `open` is
 * how many are blocking the page right now - the state the model must act on. Collapsing them into one
 * number makes "a missing dialog" and "no dialog ever" look identical, and C20's injection (auto-dismiss)
 * would then be indistinguishable from the correct behaviour.
 */

/** The slice of `webContents` this module uses. Narrow on purpose: a fake can be a plain object. */
export interface DialogTarget {
  isDestroyed(): boolean
  getURL(): string
  debugger: {
    isAttached(): boolean
    attach(protocolVersion?: string): void
    detach(): void
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>
    on(event: 'message', listener: (event: unknown, method: string, params: unknown) => void): void
    removeListener(event: 'message', listener: (event: unknown, method: string, params: unknown) => void): void
  }
}

export interface DialogRecord {
  readonly at: number
  readonly type: string
  readonly message: string
  readonly url: string
  readonly open: boolean
  /** Set when an agent-controlled tab was answered automatically. */
  readonly answer?: 'accepted' | 'dismissed'
  readonly answeredBy?: 'agent'
}

export interface DialogAnswer {
  readonly accept: boolean
  readonly promptText?: string
}

export interface DialogWatchOptions {
  /** Called for each opening dialog; null leaves it for the person (the default). */
  readonly answer?: (dialog: DialogRecord) => DialogAnswer | null
  readonly onAnswer?: (dialog: DialogRecord, answer: DialogAnswer) => void
}

/**
 * #239 policy for a tab the agent opened: never block on a person. Alerts and beforeunload are
 * acknowledged (they ask no decision); confirm and prompt are dismissed so the agent never accepts a
 * consequential question or invents text on the page's behalf. The caller records the answer visibly.
 */
export function agentDialogAnswer(type: string): DialogAnswer {
  return { accept: type === 'alert' || type === 'beforeunload' }
}

export interface DialogReport {
  /** False means we are not watching this tab; `reason` says why, and `opened`/`open` are not a zero count. */
  readonly available: boolean
  readonly reason?: string
  readonly opened: number
  readonly open: number
  readonly recent: readonly DialogRecord[]
}

/** How long to wait for `Page.enable` before calling the answer unavailable. */
const ENABLE_TIMEOUT_MS = 1_500

/** At most this many records per tab: the model needs the last few, not a history. */
const KEEP = 20

interface TabDialogs {
  target: DialogTarget
  listener: (event: unknown, method: string, params: unknown) => void
  opened: number
  records: DialogRecord[]
  open: number
  failure: string | null
  enabling: Promise<void> | null
  answer?: ((dialog: DialogRecord) => DialogAnswer | null) | undefined
  onAnswer?: ((dialog: DialogRecord, answer: DialogAnswer) => void) | undefined
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '未知错误'

export class DialogLog {
  private readonly tabs = new Map<number, TabDialogs>()

  /**
   * Start watching a tab's dialogs. Idempotent: calling it before every interaction costs one Map lookup.
   *
   * Never throws for an attach failure - the failure belongs in the answer, where it can be read, not in a
   * stack trace that turns into "the tool is broken". A stub that reports `available:false` is exactly the
   * fail-loud shape C21 asks for, and the same shape C20's count needs.
   */
  watch(tabId: number, target: DialogTarget, options: DialogWatchOptions = {}): void {
    const existing = this.tabs.get(tabId)
    if (existing !== undefined && existing.target === target) {
      existing.answer = options.answer
      existing.onAnswer = options.onAnswer
      return
    }
    if (existing !== undefined) this.stop(existing)
    const record: TabDialogs = {
      target,
      listener: () => {},
      opened: 0,
      records: [],
      open: 0,
      failure: null,
      enabling: null,
      answer: options.answer,
      onAnswer: options.onAnswer
    }
    record.listener = (_event: unknown, method: string, params: unknown): void => {
      this.handle(record, method, params)
    }
    this.tabs.set(tabId, record)
    if (target.isDestroyed()) {
      record.failure = '标签页已关闭。'
      return
    }
    try {
      if (!target.debugger.isAttached()) target.debugger.attach('1.3')
      target.debugger.on('message', record.listener)
      record.enabling = target.debugger.sendCommand('Page.enable').then(
        () => {
          record.failure = null
        },
        (error: unknown) => {
          record.failure = errorMessage(error)
        }
      )
    } catch (error) {
      record.failure = errorMessage(error)
    }
  }

  /**
   * What this tab's dialogs have done so far.
   *
   * Async because `Page.enable` may still be in flight; a sync answer would have to guess, and guessing
   * "no dialogs" is the failure this whole module exists to avoid.
   */
  async report(tabId: number): Promise<DialogReport> {
    const record = this.tabs.get(tabId)
    if (record === undefined) {
      return { available: false, reason: '这个标签没有开始记录对话框（先 observe 或 act 一次）。', opened: 0, open: 0, recent: [] }
    }
    if (record.enabling !== null) {
      await Promise.race([
        record.enabling,
        new Promise<void>((resolve) => setTimeout(resolve, ENABLE_TIMEOUT_MS))
      ])
      record.enabling = null
    }
    if (record.target.isDestroyed()) {
      this.stop(record)
      this.tabs.delete(tabId)
      return { available: false, reason: '标签页已关闭。', opened: record.opened, open: 0, recent: record.records }
    }
    if (record.failure !== null) {
      return { available: false, reason: record.failure, opened: record.opened, open: record.open, recent: record.records }
    }
    return { available: true, opened: record.opened, open: record.open, recent: record.records }
  }

  /** Stop listening for a tab. It never detaches: whoever attached the debugger (usually the collector) owns
   *  the attachment, and pulling it out here would silently stop #63's collection too. */
  forget(tabId: number): void {
    const record = this.tabs.get(tabId)
    if (record === undefined) return
    this.stop(record)
    this.tabs.delete(tabId)
  }

  private stop(record: TabDialogs): void {
    try {
      record.target.debugger.removeListener('message', record.listener)
    } catch {
      // A destroyed target may refuse; the listener goes with it either way.
    }
  }

  private handle(record: TabDialogs, method: string, params: unknown): void {
    if (method === 'Page.javascriptDialogOpening') {
      const payload = (params ?? {}) as Record<string, unknown>
      record.opened += 1
      record.open += 1
      const dialog: DialogRecord = {
        at: Date.now(),
        type: typeof payload.type === 'string' ? payload.type : 'alert',
        message: typeof payload.message === 'string' ? payload.message.slice(0, 500) : '',
        url: typeof payload.url === 'string' ? payload.url : record.target.getURL(),
        open: true
      }
      record.records.push(dialog)
      if (record.records.length > KEEP) record.records.splice(0, record.records.length - KEEP)
      let decision: DialogAnswer | null = null
      try {
        decision = record.answer?.(dialog) ?? null
      } catch {
        decision = null
      }
      if (decision !== null) {
        const answered: DialogRecord = {
          ...dialog,
          answer: decision.accept ? 'accepted' : 'dismissed',
          answeredBy: 'agent'
        }
        const last = record.records.length - 1
        record.records[last] = answered
        void record.target.debugger
          .sendCommand('Page.handleJavaScriptDialog', {
            accept: decision.accept,
            ...(decision.promptText === undefined ? {} : { promptText: decision.promptText })
          })
          .catch(() => undefined)
        try {
          record.onAnswer?.(answered, decision)
        } catch {
          // A note sink failing must not leave the page blocked.
        }
      }
      return
    }
    if (method === 'Page.javascriptDialogClosed') {
      // One close event per dialog, and it is the renderer telling us it was answered (the person or the
      // agent policy). This only stops claiming the page is blocked.
      record.open = Math.max(0, record.open - 1)
      const last = record.records.at(-1)
      if (last !== undefined) record.records[record.records.length - 1] = { ...last, open: false }
    }
  }
}

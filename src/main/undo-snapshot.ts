/**
 * A cleared list kept only as long as the undo toast that refers to it.
 *
 * Before this, the snapshot was a module variable with no expiry: clearing once and never pressing
 * Undo left every row in memory for the life of the process. The toast is five seconds, so the data
 * behind it should be too - and a failed undo re-arms the same window so Retry can still work.
 */
export interface UndoTimers {
  readonly set: (callback: () => void, ms: number) => unknown
  readonly clear: (handle: unknown) => void
}

export class UndoSnapshot<T> {
  private rows: readonly T[] = []
  private handle: unknown = null

  constructor(
    private readonly ttlMs: number,
    private readonly timers: UndoTimers
  ) {}

  /** Replace the snapshot with what was just cleared, and start its life. */
  keep(rows: readonly T[]): void {
    this.rows = [...rows]
    this.rearm()
  }

  get current(): readonly T[] {
    return this.rows
  }

  /** Keep the rows but restart the clock; used after an undo that failed and can be retried. */
  rearm(): void {
    if (this.handle !== null) this.timers.clear(this.handle)
    this.handle = this.timers.set(() => {
      this.rows = []
      this.handle = null
    }, this.ttlMs)
  }

  /** The undo succeeded: the rows are back in the store, so the copy here has no further use. */
  drop(): void {
    if (this.handle !== null) this.timers.clear(this.handle)
    this.handle = null
    this.rows = []
  }
}

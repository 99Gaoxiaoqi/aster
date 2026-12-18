/**
 * Coalesce streaming text updates: one state snapshot per ~33ms instead of one per model delta.
 *
 * The agent process already sends a full `AgentState` for every event. During a reply the model emits
 * dozens of `message_update` deltas per second, and posting a full transcript each time is wasted IPC
 * and renderer work. Streaming deltas are collected behind one trailing timer; every non-streaming
 * event (a tool step, a turn end, a stop) flushes immediately, and a direct state publish cancels any
 * pending timer so a stale snapshot can never arrive after a newer one.
 */
export const STREAM_COALESCE_MS = 33

export interface EmitClock {
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const defaultClock: EmitClock = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export interface StreamEmitter {
  /** Route one session event: streaming updates are coalesced; everything else emits at once. */
  event(event: { type?: string }, emit: () => void): void
  /** Drop a pending streaming emit without calling it. */
  cancel(): void
  pending(): boolean
}

export const createStreamEmitter = (
  delay = STREAM_COALESCE_MS,
  clock: EmitClock = defaultClock
): StreamEmitter => {
  let handle: unknown = null
  let pendingEmit: (() => void) | null = null

  const cancel = (): void => {
    if (handle !== null) {
      clock.clearTimeout(handle)
      handle = null
    }
    pendingEmit = null
  }

  return {
    event(event, emit) {
      if (event.type === 'message_update') {
        pendingEmit = emit
        if (handle === null) {
          handle = clock.setTimeout(() => {
            handle = null
            const run = pendingEmit
            pendingEmit = null
            run?.()
          }, delay)
        }
        return
      }
      cancel()
      emit()
    },
    cancel,
    pending: () => handle !== null
  }
}

const processEmitter = createStreamEmitter()

export const emitStreamEvent = (event: { type?: string }, emit: () => void): void => {
  processEmitter.event(event, emit)
}

export const cancelStreamEmit = (): void => {
  processEmitter.cancel()
}

export const resetStreamEmitForTests = (): void => {
  processEmitter.cancel()
}

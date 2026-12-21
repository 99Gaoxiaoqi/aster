/**
 * Coalesce streaming text updates: one incremental message event per ~33ms instead of one per model delta.
 *
 * During a reply the model emits dozens of `message_update` deltas per second. A flush reads only the
 * assistant row currently being written and posts it as an `agentMessage` event; it never clones or
 * serializes the whole transcript, so a long chat costs the same per delta as a new one. Every
 * non-streaming event (a tool step, a turn end, a stop) still emits a full `AgentState` snapshot at
 * once, and a direct state publish cancels any pending timer so a stale delta can never arrive after a
 * newer snapshot.
 */
import type { AgentMessage } from '../shared/types'
import type { AgentToMain } from '../shared/agent-protocol'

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

/** The only source a streaming flush needs: the row that is still being written. */
export interface StreamingRowSource {
  streamingRow(): AgentMessage | undefined
}

/**
 * Build the wire event for one streaming row. The revision shares the snapshot counter, so the
 * renderer drops a late delta by the same rule it uses for a late state.
 */
export const messageDeltaEvent = (chatId: string, message: AgentMessage, revision: number): AgentToMain => ({
  type: 'event',
  event: { type: 'agentMessage', chatId, message: structuredClone(message), revision }
})

/**
 * Publish only the row being streamed, never the transcript. Reading the row at flush time means the
 * payload is one message whether the chat holds 2 messages or 2000.
 */
export const emitStreamingDelta = (
  chatId: string,
  source: StreamingRowSource,
  isForeground: () => boolean,
  nextRevision: () => number,
  post: (message: AgentToMain) => void
): boolean => {
  const row = source.streamingRow()
  if (!isForeground() || row === undefined) return false
  post(messageDeltaEvent(chatId, row, nextRevision()))
  return true
}

/**
 * Messages typed while the agent is still answering.
 *
 * The queue lives in the agent process, not in the panel, because the reply outlives whatever the
 * panel is doing: hiding the sidebar must not drop a message the user already sent. Order is arrival
 * order. "Send now" is the one operation that is not FIFO: it takes a specific message out of the
 * middle, so the functions here return the item and the remaining list rather than hiding the splice.
 */
import type { PromptRequest, QueuedPrompt } from '../shared/types'

export interface QueueItem {
  id: string
  request: PromptRequest
  createdAt: number
  mode: 'steer' | 'followUp'
}

export interface QueueWithItem {
  items: QueueItem[]
  item: QueueItem
}

export const enqueueMessage = (
  items: readonly QueueItem[],
  request: PromptRequest,
  now: number = Date.now(),
  id: string = crypto.randomUUID()
): QueueWithItem => {
  const item: QueueItem = { id, request, createdAt: now, mode: request.mode === 'steer' ? 'steer' : 'followUp' }
  return { items: [...items, item], item }
}

/** Remove and return the oldest message, or null when the queue is empty. */
export const takeNextMessage = (
  items: readonly QueueItem[]
): { item: QueueItem; items: QueueItem[] } | null => {
  const [item, ...rest] = items
  return item === undefined ? null : { item, items: rest }
}

/** Remove and return one specific message; the rest keep their order. */
export const takeMessage = (
  items: readonly QueueItem[],
  id: string
): { item: QueueItem; items: QueueItem[] } | null => {
  const index = items.findIndex((entry) => entry.id === id)
  if (index === -1) return null
  const item = items[index]!
  return { item, items: [...items.slice(0, index), ...items.slice(index + 1)] }
}

/**
 * Put a message back at the position its arrival time gives it.
 *
 * "Send now" removes a message before it can know whether it will really get to run: a newer prompt or
 * a second send-now can take the run during the stop. Putting the message back - rather than dropping
 * it - keeps the product rule that a pressed message is answered, and the timestamp keeps the queue in
 * arrival order instead of letting the returned message jump to the back.
 */
export const requeueMessage = (
  items: readonly QueueItem[],
  item: QueueItem
): QueueItem[] => {
  const index = items.findIndex((entry) => entry.createdAt > item.createdAt)
  if (index === -1) return [...items, item]
  return [...items.slice(0, index), item, ...items.slice(index)]
}

/** The queue as the panel sees it: text and counts, no image bytes or tool payloads. */
export const summarizeQueue = (items: readonly QueueItem[]): QueuedPrompt[] =>
  items.map(({ id, request, createdAt, mode }) => ({
    id,
    text: request.text,
    createdAt,
    images: request.images?.length ?? 0,
    references: request.references?.length ?? 0,
    mode,
    ...(request.skill ? { skill: request.skill } : {})
  }))

/** After a stop, or a run ending before pi took a steer: it waits as an ordinary follow-up. */
export const holdPendingSteers = (items: readonly QueueItem[]): QueueItem[] =>
  items.map((item) => (item.mode === 'steer' ? { ...item, mode: 'followUp' as const } : item))

import type { AgentSession } from '@earendil-works/pi-coding-agent'
import type { PromptRequest } from '../../shared/types'
import { takeMessage, type QueueItem } from '../message-queue'
import { wireTextFor } from '../wire-text'

export type TurnQueueSession = Pick<AgentSession, 'steer' | 'clearQueue'>
type PiImages = Parameters<AgentSession['steer']>[1]

export const piImagesFor = (request: PromptRequest): PiImages =>
  request.images === undefined || request.images.length === 0
    ? undefined
    : request.images.map((image) => ({ type: 'image' as const, data: image.data, mimeType: image.mediaType }))

/** Put a steer into pi's steering queue; pi delivers it before the next model call. */
export const steerQueuedItem = async (session: TurnQueueSession, item: QueueItem): Promise<void> => {
  await session.steer(wireTextFor(item.request), piImagesFor(item.request))
}

export interface WithdrawalResult {
  item: QueueItem
  items: QueueItem[]
  /** True when pi had already taken the withdrawn steer; it is about to appear in the transcript. */
  selectedDelivered: boolean
}

/**
 * Withdraw one queued message. Follow-ups wait only in Aster. A steer also has a copy in pi's queue,
 * which can only be cleared whole: clear it, drop the steers pi had already delivered, and hand the
 * remaining steers back in their original order.
 */
export const withdrawQueuedMessage = async (
  session: TurnQueueSession | null,
  pending: readonly QueueItem[],
  id: string
): Promise<WithdrawalResult | null> => {
  const taken = takeMessage(pending, id)
  if (taken === null) return null
  if (taken.item.mode !== 'steer' || session === null) {
    return { item: taken.item, items: taken.items, selectedDelivered: false }
  }
  const { steering } = session.clearQueue()
  const waiting = new Map<string, number>()
  for (const text of steering) waiting.set(text, (waiting.get(text) ?? 0) + 1)
  const selectedText = wireTextFor(taken.item.request)
  const selectedWaiting = (waiting.get(selectedText) ?? 0) > 0
  if (selectedWaiting) waiting.set(selectedText, (waiting.get(selectedText) ?? 1) - 1)
  const items: QueueItem[] = []
  for (const item of taken.items) {
    if (item.mode !== 'steer') {
      items.push(item)
      continue
    }
    const text = wireTextFor(item.request)
    const count = waiting.get(text) ?? 0
    if (count <= 0) continue
    waiting.set(text, count - 1)
    items.push(item)
    await session.steer(text, piImagesFor(item.request))
  }
  return { item: taken.item, items, selectedDelivered: !selectedWaiting }
}

/** A stopped or ended run cannot deliver its steering queue; clear pi's copy so nothing old runs later. */
export const clearPiQueue = (session: TurnQueueSession | null): void => {
  session?.clearQueue()
}

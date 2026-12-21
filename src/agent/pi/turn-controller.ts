import type { AgentSession, SessionManager } from '@earendil-works/pi-coding-agent'
import type { AgentMessage, PromptRequest } from '../../shared/types'
import { normaliseSite } from '../../shared/skill-file'
import { enqueueMessage, holdPendingSteers, type QueueItem } from '../message-queue'
import { wireTextFor } from '../wire-text'
import { clearPiQueue, steerQueuedItem, withdrawQueuedMessage, type TurnQueueSession } from './turn-queue'
import { AsterPiEventMapper, type PromptRowInput } from './events'
import { prepareRetryTurn } from './retry-turn'

import { emitStreamEvent, emitStreamingDelta, cancelStreamEmit, STREAM_COALESCE_MS } from '../stream-emit'

export { emitStreamEvent, emitStreamingDelta, cancelStreamEmit, STREAM_COALESCE_MS }

export interface QueueControlPort {
  getQueue(): readonly QueueItem[]
  setQueue(items: QueueItem[]): void
  live: {
    session: TurnQueueSession
    mapper: Pick<AsterPiEventMapper, 'expectDelivery' | 'forgetDelivery' | 'clearPendingDeliveries'>
  } | null
  isActive(): boolean
  emit(): void
  continueQueue(): void
}

export const promptRowInput = (request: PromptRequest): PromptRowInput => ({
  text: request.text,
  ...(request.images !== undefined && request.images.length > 0 ? { images: request.images } : {}),
  ...(request.references !== undefined && request.references.length > 0 ? { references: request.references } : {}),
  ...(request.skill ? { skill: request.skill } : {}),
  ...(request.site ? { site: normaliseSite(request.site) } : {})
})

/** Accept a prompt while a run is active: follow-ups wait; steers also enter pi's live queue. */
export const queueRunningPrompt = async (
  request: PromptRequest,
  port: QueueControlPort
): Promise<{ accepted: true; queued: true; id: string }> => {
  const added = enqueueMessage(port.getQueue(), request)
  port.setQueue(added.items)
  port.emit()
  if (added.item.mode !== 'steer') return { accepted: true, queued: true, id: added.item.id }
  const live = port.live
  const wireText = wireTextFor(request)
  if (live === null) {
    port.setQueue(holdPendingSteers(port.getQueue()))
    port.emit()
    return { accepted: true, queued: true, id: added.item.id }
  }
  live.mapper.expectDelivery(wireText, promptRowInput(request))
  try {
    await steerQueuedItem(live.session, added.item)
  } catch (error) {
    port.setQueue(port.getQueue().filter((item) => item.id !== added.item.id))
    live.mapper.forgetDelivery(wireText)
    port.emit()
    throw error
  }
  if (!port.isActive()) {
    live.mapper.clearPendingDeliveries()
    port.setQueue(holdPendingSteers(port.getQueue()))
    clearPiQueue(live.session)
    port.emit()
    port.continueQueue()
  }
  return { accepted: true, queued: true, id: added.item.id }
}

/** pi has taken a steer into the live turn: drop its queue copy so it is not sent again as a follow-up. */
export const markSteerDelivered = (
  port: Pick<QueueControlPort, 'getQueue' | 'setQueue' | 'emit'>,
  wireText: string
): void => {
  const queue = port.getQueue()
  const index = queue.findIndex((item) => item.mode === 'steer' && wireTextFor(item.request) === wireText)
  if (index < 0) return
  port.setQueue([...queue.slice(0, index), ...queue.slice(index + 1)])
  port.emit()
}

export const holdQueuedSteers = (
  port: Pick<QueueControlPort, 'getQueue' | 'setQueue' | 'live'>
): void => {
  clearPiQueue(port.live?.session ?? null)
  port.live?.mapper.clearPendingDeliveries()
  port.setQueue(holdPendingSteers(port.getQueue()))
}

export const withdrawQueuedPrompt = async (
  id: string,
  port: Pick<QueueControlPort, 'getQueue' | 'setQueue' | 'live'>
): Promise<QueueItem | null> => {
  const live = port.live
  const result = await withdrawQueuedMessage(live?.session ?? null, port.getQueue(), id)
  if (result === null) return null
  port.setQueue(result.items)
  if (live !== null && result.item.mode === 'steer' && !result.selectedDelivered) {
    live.mapper.forgetDelivery(wireTextFor(result.item.request))
  }
  return result.item
}

export interface RetryControlPort {
  manager: SessionManager | null
  session: AgentSession
  live: {
    chatId: string
    engineId?: string
    model: string
    mapper: AsterPiEventMapper
    record: { messages: AgentMessage[] }
  }
  engineName?: string
  attach(record: unknown): void
  emit(): void
  markDeliveredSteer?: (wireText: string) => void
  startPrompt(request: PromptRequest, wireText?: string): Promise<void>
}

/** Move the leaf before the last user message, replace the mapper, and run that turn again. */
export const retryLastTurn = async (port: RetryControlPort): Promise<void> => {
  if (port.manager === null) throw new Error('This chat cannot be retried.')
  const plan = await prepareRetryTurn(port.session, port.manager, port.live.chatId, port.live.mapper.rows)
  if (plan === null) throw new Error('Nothing to retry.')
  port.live.mapper = new AsterPiEventMapper({
    rows: plan.rows,
    sessionManager: port.manager,
    ...(port.live.engineId === undefined ? {} : { engineId: port.live.engineId }),
    ...(port.engineName === undefined ? {} : { engineName: port.engineName }),
    model: port.live.model,
    ...(port.markDeliveredSteer === undefined ? {} : { onSteerDelivered: port.markDeliveredSteer })
  })
  port.live.record.messages = plan.rows
  port.attach(port.live.record)
  port.emit()
  await port.startPrompt(plan.request, plan.wireText)
}

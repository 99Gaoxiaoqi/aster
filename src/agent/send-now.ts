/**
 * "Send now" across the one await it has.
 *
 * The operation is: take a queued message, stop the reply that is running, then answer the taken
 * message. Stopping takes time - it waits for in-flight tool work within a budget - and that wait
 * yields control. During it, the agent is `idle`, so a prompt or a second send-now RPC sees an idle
 * agent and starts its own run at once. When the first send-now resumed, it started the taken message
 * on top of that run: the newer run was invalidated, and the message the user pressed "send now" for
 * was silently gone.
 *
 * The rule here is a generation check after the wait. Every start - the first send-now, a competing
 * prompt, a second send-now - bumps the generation. A send-now that comes back from the wait with a
 * generation that is no longer current has lost the run to a newer request, so it puts its message
 * back in the queue (at its arrival position) and lets that run finish; the normal queue continuation
 * answers it next. No message is dropped, and no run is started on top of another.
 *
 * The process wiring is an interface so this interleaving can be tested without Electron: the bug is
 * in the order of these calls, not in what they do.
 */
import type { AgentRunStatus, PromptRequest } from '../shared/types'
import { requeueMessage, takeMessage, type QueueItem } from './message-queue'

export interface SendNowHost<State> {
  queue(): readonly QueueItem[]
  setQueue(items: QueueItem[]): void
  status(): AgentRunStatus
  /** Bump the generation, abort the running reply, mark what it wrote stopped; return the new generation. */
  beginStop(): number
  /** Wait out the stop budget, then clear the error and publish the state. */
  settleStop(): Promise<void>
  generation(): number
  start(request: PromptRequest): void
  /** Start the oldest queued message when no run is active; a no-op while one is. */
  resumeQueue(): void
  emit(): void
  state(): State
}

export const sendQueuedNow = async <State>(host: SendNowHost<State>, id: string): Promise<State> => {
  const taken = takeMessage(host.queue(), id)
  if (!taken) {
    // Already gone: the message is being answered, or the queue was cleared. The person's intent is
    // satisfied either way, so this is a no-op - not an error to paint in red. When this threw, the
    // harmless race showed up as "That message is no longer queued." on a panel that had done nothing
    // wrong, and the message it was about was on its way to being answered.
    return host.state()
  }
  host.setQueue(taken.items)

  if (host.status() === 'running' || host.status() === 'starting') {
    const myGeneration = host.beginStop()
    await host.settleStop()
    if (host.generation() !== myGeneration) {
      // A newer request already owns the run. The taken message goes back to the queue instead of
      // starting a second run over the top of it; it is answered when that run finishes normally.
      host.setQueue(requeueMessage(host.queue(), taken.item))
      host.emit()
      // ...unless that run already finished during the wait. Then no completion event will ever
      // fire again, and without this the pressed message would sit in the queue until the user
      // typed something else. A no-op while a run is still active.
      host.resumeQueue()
      return host.state()
    }
  }

  host.start(taken.item.request)
  return host.state()
}

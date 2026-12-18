import { randomUUID } from 'node:crypto'

import type { CrxEvent } from '../../shared/extensions'

export interface AckWorker {
  startTask?: () => { end(): void }
}

/**
 * Keeps a service worker alive while an event's listeners run, until the preload acknowledges that
 * their returned promises settled or the hold expires. Only workers receive ack tokens.
 */
export class EventAckTracker {
  private readonly entries = new Map<string, () => void>()

  constructor(private readonly holdMs = 5 * 60_000) {}

  start(
    extensionId: string,
    worker: AckWorker,
    deliver: (event: CrxEvent) => void,
    event: CrxEvent
  ): void {
    let task: { end(): void } | undefined
    try {
      task = worker.startTask?.()
    } catch {
      // Already stopping, or an Electron without tasks: sent all the same.
    }
    const ack = `${extensionId}:${randomUUID()}`
    const end = (): void => {
      clearTimeout(timer)
      this.entries.delete(ack)
      try {
        task?.end()
      } catch {
        // The worker is gone.
      }
    }
    const timer = setTimeout(end, this.holdMs)
    timer.unref?.()
    this.entries.set(ack, end)
    try {
      deliver({ ...event, ack })
    } catch (error) {
      end()
      console.warn(`[extensions] ${extensionId}: its worker did not take an event`, error)
    }
  }

  /** Acknowledge one token if it belongs to this extension; returns whether it was live. */
  ack(extensionId: string, ack: string): boolean {
    if (!ack.startsWith(`${extensionId}:`)) return false
    const end = this.entries.get(ack)
    if (end === undefined) return false
    end()
    return true
  }

  dispose(): void {
    for (const end of [...this.entries.values()]) end()
  }
}

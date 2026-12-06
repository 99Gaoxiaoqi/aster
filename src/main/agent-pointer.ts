/**
 * Where the agent is pointing, read off the debugger commands it sends.
 *
 * The agent drives pages through CDP (Aster's own tools, an external client, or an extension using the
 * debugger). This sits on that debugger's `sendCommand` and reads only the mouse's point: nothing extra
 * reaches the page, so what a page can observe of the agent stays exactly the input it already got.
 *
 * A press waits (briefly) for the cursor to arrive before the click is sent, which is what makes the
 * click legible. A move or a scroll goes at once. Keys leave the pointer alone. Anything failing lets
 * the command through unchanged: a visual must never break the action it describes.
 */
import type { WebContents } from 'electron'

import { AGENT_CURSOR, pointOf, type CursorPoint } from '../shared/agent-cursor'

type Send = (method: string, ...args: [params?: object, sessionId?: string]) => Promise<unknown>

export function watchAgentPointer(
  contents: WebContents,
  options: {
    /** The tab is the agent's to drive (its own or an external agent's). */
    active: () => boolean
    pointer: (at: CursorPoint, press: boolean) => Promise<void> | void
  }
): void {
  const debuggerSession = contents.debugger
  const send = debuggerSession.sendCommand.bind(debuggerSession) as Send
  debuggerSession.sendCommand = async (method: string, ...args: [params?: object, sessionId?: string]) => {
    const [params, sessionId] = args
    const at = pointOf(method, params)
    // A child target's coordinates are its own frame's; following them would draw the cursor in the
    // wrong place. Its own session id is the fact that says so.
    if (at === null || sessionId !== undefined || contents.isDestroyed() || !options.active()) {
      return send(method, ...args)
    }
    let arrived: Promise<void> | void
    try {
      arrived = options.pointer({ x: at.x, y: at.y }, at.press)
    } catch {
      arrived = undefined
    }
    if (at.press && arrived) {
      const { promise, resolve } = Promise.withResolvers<void>()
      setTimeout(resolve, AGENT_CURSOR.pressHoldMs)
      await Promise.race([Promise.resolve(arrived).catch(() => undefined), promise])
    }
    return send(method, ...args)
  }
}

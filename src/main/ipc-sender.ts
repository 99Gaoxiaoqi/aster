/**
 * Who may call a privileged IPC channel.
 *
 * Every `ipcMain.handle` in `src/main` goes through `handleIpc` (`ipc-handle.ts`), and every call names
 * the sender roles it admits. A role is not a claim about the channel name: it is the webContents the
 * window factory registered, checked together with the document that webContents is showing.
 *
 * The three roles today:
 *   shell      a regular or private Aster window showing the shell renderer (`index.html`, or the dev
 *              server origin in development) through the privileged preload
 *   little     the Little Window showing `little.html` (or the dev server origin) - it shares the same
 *              preload, so without the role check it could call every shell channel
 *   extension  an extension frame or popup (`chrome-extension://<id>/...`); the extension shim handler
 *              still checks the manifest permission and the caller's session after this gate admits it
 *
 * The registry is keyed by webContents id, an identity the page cannot choose, and each surface also
 * answers whether a frame URL is one of its own documents - the same navigation lock the window factory
 * uses, so a shell webContents that somehow navigated away does not inherit the bridge.
 *
 * Nothing here imports Electron at runtime, so the decision table and the wrapper are testable in
 * plain Node.
 */

import type { IpcMainInvokeEvent } from 'electron'

export type IpcSenderRole = 'shell' | 'little' | 'extension'

/** A live privileged webContents and the document it is allowed to show. */
export interface IpcSurface {
  readonly role: Exclude<IpcSenderRole, 'extension'>
  readonly allowsUrl: (url: string) => boolean
}

export interface IpcSenderFacts {
  readonly senderId: number
  readonly frameId: number
  /** True only for the top-level frame of the webContents; Electron's frame ids are not 0-based. */
  readonly isMainFrame: boolean
  readonly frameUrl: string | null
}

const surfaces = new Map<number, IpcSurface>()

/** Remember a window's webContents as a privileged surface; the returned function forgets it. */
export const registerIpcSurface = (webContentsId: number, surface: IpcSurface): (() => void) => {
  surfaces.set(webContentsId, surface)
  return () => {
    if (surfaces.get(webContentsId) === surface) surfaces.delete(webContentsId)
  }
}

/** The role a webContents was registered with, or undefined when it is not a privileged surface. */
export const ipcSurfaceRole = (webContentsId: number): IpcSurface['role'] | undefined =>
  surfaces.get(webContentsId)?.role

/** Reduce an Electron invoke event to the facts the decision reads; absent frame means no URL. */
export const ipcSenderFacts = (event: {
  sender: { id: number }
  frameId: number
  senderFrame: { url: string; parent: unknown | null } | null
}): IpcSenderFacts => ({
  senderId: event.sender.id,
  frameId: event.frameId,
  isMainFrame: event.senderFrame !== null && event.senderFrame.parent === null,
  frameUrl: event.senderFrame?.url ?? null
})

/**
 * Whether this sender may call a channel that admits exactly `allowed`.
 *
 * A shell or Little window is trusted only in its main frame (`senderFrame.parent === null`), only while
 * registered,
 * and only while the frame is showing one of its own documents. Extension pages are recognised by
 * their `chrome-extension://` frame URL; the shim handler narrows that to the caller's own session and
 * manifest permission before doing any work.
 */
export const isAllowedIpcSender = (facts: IpcSenderFacts, allowed: readonly IpcSenderRole[]): boolean => {
  const url = facts.frameUrl ?? ''
  if (allowed.includes('extension') && url.startsWith('chrome-extension://')) return true
  if (!facts.isMainFrame) return false
  const surface = surfaces.get(facts.senderId)
  if (surface === undefined || !allowed.includes(surface.role)) return false
  return surface.allowsUrl(url)
}

export type IpcHandler<Result> = (event: IpcMainInvokeEvent, ...args: any[]) => Result | Promise<Result>

/**
 * The behaviour behind `handleIpc`: refuse before the handler runs, log one line, throw so the
 * renderer's `invoke` rejects. Kept here, free of the Electron import, so the pass/refuse contract
 * itself is what the unit tests exercise.
 */
export const guardIpcHandler =
  <Result>(
    channel: string,
    allowed: readonly IpcSenderRole[],
    handler: IpcHandler<Result>,
    warn: (line: string) => void = (line) => console.warn(line)
  ): ((event: IpcMainInvokeEvent, ...args: any[]) => Result | Promise<Result>) =>
  (event, ...args) => {
    const facts = ipcSenderFacts(event)
    if (!isAllowedIpcSender(facts, allowed)) {
      warn(
        `[ipc] refused ${channel} from webContents ${facts.senderId} frame ${facts.frameId} (${facts.frameUrl ?? 'no url'}); allowed: ${allowed.join(', ')}`
      )
      throw new Error(`IPC sender is not allowed to call ${channel}`)
    }
    return handler(event, ...args)
  }

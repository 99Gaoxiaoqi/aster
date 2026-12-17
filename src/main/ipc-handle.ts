/**
 * The one registration point for privileged IPC.
 *
 * `handleIpc(channel, allowed, handler)` wraps `ipcMain.handle` with `guardIpcHandler` (see
 * `ipc-sender.ts`): a call whose sender is not one of the roles named in `allowed` never reaches the
 * handler, the caller's promise rejects, and one line is logged with the channel, the webContents id
 * and the frame URL.
 *
 * Every handler in `src/main` calls this instead of `ipcMain.handle`; `tests/ipc-sender-gate.test.ts`
 * counts direct `ipcMain.handle(` occurrences so a new handler cannot quietly skip the gate.
 */

import { ipcMain } from 'electron'

import { guardIpcHandler, type IpcHandler, type IpcSenderRole } from './ipc-sender'

export function handleIpc<Result>(
  channel: string,
  allowed: readonly IpcSenderRole[],
  handler: IpcHandler<Result>
): void {
  ipcMain.handle(channel, guardIpcHandler(channel, allowed, handler))
}

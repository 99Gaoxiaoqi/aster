/**
 * The draft-attachment IPC family: put, read and clear the bytes a message has not been sent with yet.
 *
 * Owns: `aster:draft:*` - three channels. The directory and the file work belong to `draft-media.ts`;
 * what is here is only the join with the app's user-data directory.
 *
 * Why this field comes through the door: `getPath('userData')` is read per call, so a channel answered
 * before the profile directory is final still lands in the right place.
 *
 * Registration: called from inside `registerIpc()` where these three handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'
import { join } from 'node:path'

import { DRAFT_MEDIA_ROOT, clearDraftMedia, readDraftMedia, saveDraftMedia } from '../draft-media'

export interface DraftIpcDeps {
  /** Electron's `app`, for `getPath('userData')`. */
  app: Pick<Electron.App, 'getPath'>
}

export function registerDraftIpc(deps: DraftIpcDeps): void {
ipcMain.handle('aster:draft:put', (_event, input: { chatId: string; id: string; mediaType: string; data: string }) =>
  saveDraftMedia(join(deps.app.getPath('userData'), DRAFT_MEDIA_ROOT), input.chatId, input)
)
ipcMain.handle('aster:draft:read', (_event, chatId: string, path: string) =>
  readDraftMedia(join(deps.app.getPath('userData'), DRAFT_MEDIA_ROOT), chatId, path)
)
ipcMain.handle('aster:draft:clear', (_event, chatId: string) =>
  clearDraftMedia(join(deps.app.getPath('userData'), DRAFT_MEDIA_ROOT), chatId)
)
}

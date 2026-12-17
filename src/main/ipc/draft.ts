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

import { handleIpc } from '../ipc-handle'
import { join } from 'node:path'

import { DRAFT_MEDIA_ROOT, clearDraftMedia, readDraftMedia, saveDraftMedia } from '../draft-media'

export interface DraftIpcDeps {
  /** Electron's `app`, for `getPath('userData')`. */
  app: Pick<Electron.App, 'getPath'>
}

export function registerDraftIpc(deps: DraftIpcDeps): void {
handleIpc('aster:draft:put', ['shell'], (_event, input: { chatId: string; id: string; mediaType: string; data: string }) =>
  saveDraftMedia(join(deps.app.getPath('userData'), DRAFT_MEDIA_ROOT), input.chatId, input)
)
handleIpc('aster:draft:read', ['shell'], (_event, chatId: string, path: string) =>
  readDraftMedia(join(deps.app.getPath('userData'), DRAFT_MEDIA_ROOT), chatId, path)
)
handleIpc('aster:draft:clear', ['shell'], (_event, chatId: string) =>
  clearDraftMedia(join(deps.app.getPath('userData'), DRAFT_MEDIA_ROOT), chatId)
)
}

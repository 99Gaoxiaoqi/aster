/**
 * One download list for the whole browser, fed by every profile's session.
 *
 * Downloads are deliberately not per profile: a file lands in one folder on this computer, and the
 * downloads page is where a person looks for it regardless of which space started it. Attaching the
 * listener per session is what makes that true; the listener body is one function so a profile's
 * session cannot drift into a second, differently shaped row.
 *
 * This module owns the live items, the save paths reserved in this run, and the ids the user cancelled.
 * The composition root owns the store and the extension shim, and passes them in because those also
 * serve other surfaces. `takePendingDownloadId` is the one hand-off from an extension-started download:
 * the event carries no correlation id, so the caller names it synchronously before `downloadURL`.
 */
import { existsSync } from 'node:fs'

import type { DownloadItem, Session } from 'electron'

import {
  safeDownloadName,
  safeSavePath,
  stateFor,
  type DownloadRecord
} from '../download-store'
import type { ExtensionShims } from '../extensions/shims'

export interface DownloadRuntimeDeps {
  /** The store, read per event: null until bootstrap has opened it. */
  downloads: () => { upsert: (row: DownloadRecord) => void; update: (id: string, patch: Partial<DownloadRecord>) => void } | null
  extensionShims: () => Pick<ExtensionShims, 'downloadsChanged'> | null
  takePendingDownloadId: () => string | null
  newDownloadId: () => string
  downloadsFolder: () => string
  broadcast: (event: unknown) => void
}

export interface DownloadRuntime {
  installListener: (session: Session) => void
  live: (id: string) => DownloadItem | undefined
  /** Record a user's cancel before calling it; the done event can arrive in the same tick. */
  cancelByUser: (id: string) => boolean
}

export function initDownloadRuntime(deps: DownloadRuntimeDeps): DownloadRuntime {
  const liveDownloads = new Map<string, DownloadItem>()
  const reservedDownloadPaths = new Set<string>()
  const cancelledByUser = new Set<string>()

  const installListener = (browsingSession: Session): void => {
    browsingSession.on('will-download', (_event, item) => {
      // An extension's `downloads.download` names the row before the item exists; anything else gets a
      // fresh id. One pending id, consumed once, is enough because the call is synchronous with the event.
      const id = deps.takePendingDownloadId() ?? deps.newDownloadId()
      // The system Downloads folder, and no save-as dialog: the event handler is the only place
      // `setSavePath` can be called before Electron asks, and asking is the thing being avoided.
      // `safeSavePath` is what stops the server's filename from choosing a directory.
      const saveTarget = safeSavePath(deps.downloadsFolder(), item.getFilename(), (candidate) =>
        existsSync(candidate) || reservedDownloadPaths.has(candidate)
      )
      reservedDownloadPaths.add(saveTarget)
      item.setSavePath(saveTarget)

      const row: DownloadRecord = {
        id,
        filename: safeDownloadName(item.getFilename()),
        url: item.getURL(),
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        state: 'running',
        path: '',
        startedAt: Date.now()
      }
      liveDownloads.set(id, item)
      deps.downloads()?.upsert(row)
      deps.extensionShims()?.downloadsChanged()
      item.on('updated', (_event, state) => {
        deps.downloads()?.update(id, {
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes(),
          state: stateFor(state)
        })
        deps.extensionShims()?.downloadsChanged()
      })
      item.once('done', (_event, state) => {
        liveDownloads.delete(id)
        reservedDownloadPaths.delete(saveTarget)
        const final = stateFor(state)
        deps.downloads()?.update(id, {
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes(),
          // A cancel the user asked for is not the same fact as a download the server cut off, even
          // though Electron reports both as `cancelled`. The page should not call the user's own click
          // a failure, and it should not offer to retry it either - so the person's cancel gets its own
          // state instead of borrowing `interrupted`.
          state: final === 'failed' && cancelledByUser.has(id) ? 'cancelled' : final,
          path: state === 'completed' ? item.getSavePath() : ''
        })
        cancelledByUser.delete(id)
        deps.extensionShims()?.downloadsChanged()
        // One toast per arrival, not a row update nobody is looking at: a download belongs to the
        // browser, and the person who started it is usually reading another page by the time it lands.
        if (final === 'done') deps.broadcast({ type: 'ux', notice: { kind: 'download-done', name: row.filename } })
      })
    })
  }

  return {
    installListener,
    live: (id) => liveDownloads.get(id),
    cancelByUser: (id) => {
      const item = liveDownloads.get(id)
      if (item === undefined) return false
      // Recorded before `cancel()`: the done event can arrive in the same tick, and by then the
      // difference between a user's cancel and a dropped connection is no longer visible.
      cancelledByUser.add(id)
      item.cancel()
      return true
    }
  }
}

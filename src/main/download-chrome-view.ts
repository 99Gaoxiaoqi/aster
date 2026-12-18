/**
 * One download row, in the shape Chrome's `downloads` API describes it.
 *
 * Kept out of `extensions/shims.ts` because that file needs Electron to exist at all, and the one
 * interesting decision here - what a cancelled download looks like to an extension - is worth a test
 * that runs without a window. The shim keeps the live-integration half (numeric ids, event fan-out);
 * this keeps the mapping.
 *
 * Chrome has three states and this browser has five, so the extra two have to be said in Chrome's own
 * vocabulary rather than invented into it:
 *
 *   ours `failed`     -> Chrome `interrupted`   (Chrome has no separate "failed")
 *   ours `cancelled`  -> Chrome `interrupted` + `error: 'USER_CANCELED'`, which is exactly how
 *                        Chrome reports a download the person stopped themselves.
 *
 * `canResume` stays true for a cancelled download: an extension that offers "download it again" is
 * offering something that works. It is spelled as a list of states rather than `state === 'interrupted'`
 * so the next reader cannot reduce it back to the string comparison and silently make it false again.
 */
import type { DownloadRecord } from './download-store'

export type ChromeDownloadState = 'in_progress' | 'interrupted' | 'complete'

export interface ChromeDownload {
  readonly id: number
  readonly url: string
  readonly filename: string
  readonly state: ChromeDownloadState
  readonly paused: boolean
  readonly canResume: boolean
  readonly error: string | undefined
  readonly bytesReceived: number
  readonly totalBytes: number
  readonly fileSize: number
  readonly startTime: string
  readonly exists: boolean
  readonly incognito: boolean
  readonly danger: 'safe'
  readonly byExtensionId: undefined
}

/** Chrome's `canResume`: a download a person stopped can be fetched again. */
const RESUMABLE = new Set<DownloadRecord['state']>(['interrupted', 'cancelled'])

export const chromeDownloadView = (row: DownloadRecord, id: number): ChromeDownload => {
  const state: ChromeDownloadState =
    row.state === 'done' ? 'complete' : row.state === 'running' ? 'in_progress' : 'interrupted'
  return {
    id,
    url: row.url,
    filename: row.path || row.filename,
    state,
    paused: false,
    canResume: RESUMABLE.has(row.state),
    error: row.state === 'cancelled' ? 'USER_CANCELED' : undefined,
    bytesReceived: row.receivedBytes,
    totalBytes: row.totalBytes,
    fileSize: row.state === 'done' ? row.receivedBytes : 0,
    startTime: new Date(row.startedAt).toISOString(),
    exists: row.path !== '' && row.removed !== true,
    incognito: false,
    danger: 'safe',
    byExtensionId: undefined
  }
}

/**
 * The downloads page's write path, in one place.
 *
 * Same reason as `activity-commands.ts`: every link on that page writes - forget one row, clear the list,
 * reveal a file, open it, cancel a run, or start a media download - and each of those used to reach into a
 * module-level `let` of the composition root. The media download is the one #110 was written for; the rest
 * came along because leaving them behind would have moved the page and kept its door just as wide.
 *
 * Outcomes are words, not sentences: the page owns the copy.
 */
import type { DownloadRecord, DownloadStore } from './download-store'
import type { DownloadRuntime } from './downloads/install'
import { clearedDownloads } from './cleared-snapshots'
import type { MediaManager } from './media-manager'
import type { MediaQuality } from '../shared/media'

/** The canvas the page fills: rows plus the media items a `?media=` link can name, read per request. */
export interface DownloadsPageData {
  rows: () => readonly DownloadRecord[]
  media: () => ReturnType<MediaManager['allItems']>
}

/**
 * What a link did, in the words the page can translate.
 *
 * Each value is the page's whole input contract:
 *
 *   gone         the row was already absent; the page says so instead of "forgotten"
 *   forgotten    the row left the list; a run that was still arriving was stopped first, so nothing
 *                keeps writing bytes to a row nobody can see
 *   cleared      the list was emptied and an undo snapshot kept; `count` is how many rows can come back
 *   revealed     the shell opened the file's folder
 *   missing      there is no row, or it has no path on disk: nothing was opened
 *   opened       the shell opened the file, and it reported no problem
 *   openFailed   the shell refused; `detail` is its own sentence, shown as-is
 *   cancelled    a live run was stopped by the person, and it is now `cancelled`, not `interrupted`
 *   ended        nothing was running, so there was nothing to cancel
 *   mediaStarted the media manager accepted the request; the row appears when the download begins
 *   mediaFailed  it refused; `detail` is the reason and the page shows it (the #84 sentence)
 */
export type DownloadsOutcome =
  | { kind: 'gone' }
  | { kind: 'forgotten' }
  | { kind: 'cleared'; count: number }
  | { kind: 'revealed' }
  | { kind: 'missing' }
  | { kind: 'opened' }
  | { kind: 'openFailed'; detail: string }
  | { kind: 'cancelled' }
  | { kind: 'ended' }
  | { kind: 'mediaStarted' }
  | { kind: 'mediaFailed'; detail: string }

export interface DownloadsCommandDeps {
  downloads: () => DownloadStore | null
  /** The will-download listener's live runs; null before the listener is installed. */
  runtime: () => DownloadRuntime | null
  media: () => MediaManager | null
  /** The shell's two file operations, passed in so this module is testable without Electron. */
  reveal: (path: string) => void
  open: (path: string) => Promise<string>
  broadcast: (event: unknown) => void
}

export interface DownloadsCommands {
  forget(id: string): DownloadsOutcome
  clear(): DownloadsOutcome
  reveal(id: string): Promise<DownloadsOutcome>
  open(id: string): Promise<DownloadsOutcome>
  cancel(id: string): DownloadsOutcome
  /** `?media=…`: start one download through its owner, and say whether it started. */
  startMedia(tabId: number, itemId: string, quality: MediaQuality): Promise<DownloadsOutcome>
}

export function createDownloadsCommands(deps: DownloadsCommandDeps): DownloadsCommands {
  return {
    forget(id) {
      const row = deps.downloads()?.get(id)
      if (row === undefined) return { kind: 'gone' }
      // Forgetting a row that is still arriving used to leave the bytes running: the row left the list,
      // the `DownloadItem` did not stop, and the file kept growing with nothing left to click. Stop it
      // first. The cancel lands as `cancelled` - the person's own action - and the row then leaves like
      // any other, because forgetting is about the list and cancelling is about the download.
      if (row.state === 'running') {
        if (deps.runtime()?.cancelByUser(id) !== true) deps.media()?.cancel(id)
      }
      const kept = (deps.downloads()?.list() ?? []).filter((entry) => entry.id !== id)
      deps.downloads()?.clear()
      for (const entry of [...kept].reverse()) deps.downloads()?.upsert(entry)
      return { kind: 'forgotten' }
    },
    clear() {
      const rows = deps.downloads()?.list() ?? []
      clearedDownloads.keep(rows)
      deps.downloads()?.clear()
      deps.broadcast({
        type: 'ux',
        notice: { kind: 'downloads-cleared', count: clearedDownloads.current.length }
      })
      return { kind: 'cleared', count: clearedDownloads.current.length }
    },
    async reveal(id) {
      const row = deps.downloads()?.get(id)
      if (row === undefined || row.path === '') return { kind: 'missing' }
      deps.reveal(row.path)
      return { kind: 'revealed' }
    },
    async open(id) {
      const row = deps.downloads()?.get(id)
      if (row === undefined || row.path === '') return { kind: 'missing' }
      const problem = await deps.open(row.path)
      return problem === '' ? { kind: 'opened' } : { kind: 'openFailed', detail: problem }
    },
    cancel(id) {
      if (deps.runtime()?.cancelByUser(id) === true) return { kind: 'cancelled' }
      if (deps.media()?.cancel(id) === true) {
        deps.downloads()?.update(id, { state: 'interrupted' })
        return { kind: 'cancelled' }
      }
      return { kind: 'ended' }
    },
    async startMedia(tabId, itemId, quality) {
      const media = deps.media()
      try {
        if (media === null || !Number.isFinite(tabId)) throw new Error('那个页面已经不在了')
        await media.downloadItem(tabId, itemId, quality)
        return { kind: 'mediaStarted' }
      } catch (error) {
        return { kind: 'mediaFailed', detail: error instanceof Error ? error.message : String(error) }
      }
    }
  }
}

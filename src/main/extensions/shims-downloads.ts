/**
 * `chrome.downloads`, lifted out of `shims.ts` whole (`#108` cut 4 of six).
 *
 * The method bodies below are the ones `shims.ts` had, line for line: this cut changed no statement.
 * Exactly one visibility keyword changed - `downloads` went `private` -> `protected`, because `invoke`
 * still dispatches to it from the subclass. Every helper it calls stayed `private`: nothing outside
 * this family ever reached them. `downloadsChanged` was already public and stays so, because
 * `downloads/install.ts` and `extensions/setup.ts` call it on `ExtensionShims`.
 *
 * `matchesFilter`, the `chromeDownloadView` / `DownloadRecord` imports and the `app` / `shell`
 * imports came along too: this section was their last caller in `shims.ts`.
 *
 * Scope, because it must not be overread: downloads has no cases in the 24-case snapshot at all, and
 * `invoke` plus this assembly layer have no runtime baseline because `shims.ts` imports `electron` at
 * module top.
 */
import { rmSync } from 'node:fs'

import { app, shell } from 'electron'

import { isInFolder, type DownloadRecord } from '../download-store'
import { chromeDownloadView } from '../download-chrome-view'
import { IdentityOffscreenRuntimeSessionsShim } from './shims-identity'
import type { Caller, ShimsHost } from './shims-host'

/** Chrome's download filters are regular expressions; a literal that is not one is matched literally. */
const matchesFilter = (pattern: string, value: string): boolean => {
  try {
    return new RegExp(pattern).test(value)
  } catch {
    return value.includes(pattern)
  }
}

/** The part of `ExtensionShims` that answers `chrome.downloads`: a numeric id registry over rows. */
export abstract class DownloadsShim extends IdentityOffscreenRuntimeSessionsShim {
  /** Chrome download ids are numbers; the store keys rows by string ids. One registry per run. */
  private readonly downloadIds = new Map<string, number>()
  private readonly downloadRows = new Map<number, string>()
  private nextDownloadId = 1
  private downloadSnapshot = new Map<string, DownloadRecord>()

  // --- downloads -----------------------------------------------------------

  private numericDownloadId(rowId: string): number {
    const known = this.downloadIds.get(rowId)
    if (known !== undefined) return known
    const id = this.nextDownloadId++
    this.downloadIds.set(rowId, id)
    this.downloadRows.set(id, rowId)
    return id
  }

  private rowIdOfDownload(id: unknown): string {
    const row = this.downloadRows.get(Number(id))
    if (row === undefined || this.host.downloads?.get(row) === undefined) {
      throw new Error(`Invalid download id ${String(id)}`)
    }
    return row
  }

  private chromeDownload(row: DownloadRecord): Record<string, unknown> {
    // The mapping itself (three Chrome states from five of ours, and what a cancelled row means to an
    // extension) lives in `download-chrome-view.ts`, where it can be tested without Electron.
    return { ...chromeDownloadView(row, this.numericDownloadId(row.id)) }
  }

  protected downloads(caller: Caller, method: string, args: unknown[]): unknown {
    const downloads = this.host.downloads
    if (downloads === undefined) throw new Error('Downloads are not available in this session')
    if (method === 'downloads.open' && !(caller.manifest.permissions ?? []).includes('downloads.open')) {
      throw new Error(`${caller.extensionId} has no "downloads.open" permission`)
    }
    switch (method) {
      case 'downloads.download': {
        const options = (args[0] ?? {}) as { url?: string }
        const url = String(options.url ?? '')
        if (!/^https?:/i.test(url)) throw new Error('Invalid URL')
        const id = downloads.start(url)
        if (id === null) throw new Error('The download could not be started.')
        const row = downloads.get(id)
        return row === undefined ? this.numericDownloadId(id) : this.chromeDownload(row).id
      }
      case 'downloads.search': {
        const query = (args[0] ?? {}) as {
          id?: number
          url?: string
          filename?: string
          state?: string
          limit?: number
        }
        const match = (row: DownloadRecord): boolean => {
          if (query.id !== undefined && this.downloadIds.get(row.id) !== query.id) return false
          const item = this.chromeDownload(row)
          if (query.state !== undefined && item['state'] !== query.state) return false
          if (query.url !== undefined && !matchesFilter(query.url, row.url)) return false
          if (query.filename !== undefined && !matchesFilter(query.filename, item['filename'] as string)) {
            return false
          }
          return true
        }
        const rows = downloads.list().filter(match)
        const limited = query.limit !== undefined ? rows.slice(-Math.max(0, query.limit)) : rows
        return limited.map((row) => this.chromeDownload(row))
      }
      case 'downloads.pause':
      case 'downloads.resume':
      case 'downloads.cancel':
        return this.downloadAction(
          method.slice('downloads.'.length),
          this.rowIdOfDownload(args[0]),
          downloads
        )
      case 'downloads.removeFile': {
        const rowId = this.rowIdOfDownload(args[0])
        const row = downloads.get(rowId)
        if (row === undefined) throw new Error(`Invalid download id ${String(args[0])}`)
        if (row.state !== 'done') throw new Error('The download has not finished.')
        if (row.removed === true) return undefined
        if (row.path === '' || !isInFolder(row.path, app.getPath('downloads'))) {
          throw new Error('Refusing to remove a file outside the Downloads folder.')
        }
        rmSync(row.path, { force: true })
        downloads.markRemoved(rowId)
        this.downloadsChanged()
        return undefined
      }
      case 'downloads.erase': {
        const query = (args[0] ?? {}) as { id?: number }
        const matched = downloads.list().filter(
          (row) => query.id === undefined || this.downloadIds.get(row.id) === query.id
        )
        const erased: number[] = []
        for (const row of matched) {
          if (downloads.remove(row.id)) erased.push(this.numericDownloadId(row.id))
        }
        this.downloadsChanged()
        return erased
      }
      case 'downloads.open':
      case 'downloads.show': {
        const row = downloads.get(this.rowIdOfDownload(args[0]))
        if (row === undefined) throw new Error(`Invalid download id ${String(args[0])}`)
        if (row.path === '') throw new Error('The download has not finished.')
        if (method === 'downloads.show') {
          shell.showItemInFolder(row.path)
          return undefined
        }
        // An extension may open a file it downloaded, which is a Chrome permission of its own; it is
        // still not allowed to launch an arbitrary executable without the user's Downloads folder.
        void shell.openPath(row.path)
        return undefined
      }
      case 'downloads.showDefaultFolder':
        void shell.openPath(app.getPath('downloads'))
        return undefined
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private downloadAction(
    action: string,
    rowId: string,
    downloads: NonNullable<ShimsHost['downloads']>
  ): unknown {
    const ok =
      action === 'pause'
        ? downloads.pause(rowId)
        : action === 'resume'
          ? downloads.resume(rowId)
          : downloads.cancel(rowId)
    if (!ok) throw new Error(`The download cannot be ${action}d.`)
    return undefined
  }

  /** Download rows changed: `onCreated` for new ones, `onChanged` for progress or state. */
  downloadsChanged(quiet = false): void {
    const rows = this.host.downloads?.list() ?? []
    const after = new Map(rows.map((row) => [row.id, row]))
    for (const [id, row] of after) {
      const before = this.downloadSnapshot.get(id)
      const numeric = this.numericDownloadId(id)
      if (before === undefined) {
        if (!quiet) this.broadcast('downloads.onCreated', [this.chromeDownload(row)], 'downloads')
        continue
      }
      if (quiet) continue
      const delta: Record<string, unknown> = {}
      if (before.state !== row.state) {
        delta['state'] = this.chromeDownload(row)['state']
      }
      if (before.receivedBytes !== row.receivedBytes) delta['bytesReceived'] = row.receivedBytes
      if (before.path !== row.path) delta['filename'] = row.path === '' ? row.filename : row.path
      if (Object.keys(delta).length > 0) {
        this.broadcast('downloads.onChanged', [numeric, delta], 'downloads')
      }
    }
    if (!quiet) {
      for (const id of this.downloadSnapshot.keys()) {
        if (!after.has(id)) {
          this.broadcast('downloads.onErased', [this.downloadIds.get(id) ?? -1], 'downloads')
        }
      }
    }
    this.downloadSnapshot = after
  }
}

/**
 * Turning a handle into a tab: webContents id, process id, or tab id.
 *
 * These five answers were methods on `BrowserManager` and every one of them is a pure read over the tab
 * record map - no view is created, nothing is published, nothing is saved. They live outside the class
 * because the class is the browser's composition root, and "which tab is this webContents" is not part of
 * assembling one (#89).
 *
 * `tabForWebContents` deliberately stayed behind. It reads `record.private` and then asks the manager for
 * `info(record)`, the class's serializer; carrying that here would move the class's spine out under the
 * name of a lookup.
 *
 * The bodies are the methods, copied. The only edits are the four a move like this needs: `this.tabs` ->
 * `records`, `this.processIdOf(` -> `processIdOf(`, and - where a body would have built a map view - the
 * same `[...records.values()]`. Anything else in the diff would mean a hand edited the logic while moving
 * it, and then "the rules did not change" would not be checkable.
 */

import type { WebContents } from 'electron'

/**
 * The part of a tab record these lookups read. Structural, so a `TabRecord` fits without the manager
 * exporting its private shape.
 */
export interface LookupRecord {
  readonly id: number
  readonly view: {
    readonly webContents: WebContents
    getBounds(): { width: number; height: number }
  }
}

/** The tab a `webContents` id belongs to, or null when it is not one of ours. */
export const tabIdOfWebContents = (records: Map<number, LookupRecord>, contentsId: number): number | null => {
  for (const record of records.values()) {
    if (record.view.webContents.isDestroyed()) continue
    if (record.view.webContents.id === contentsId) return record.id
  }
  return null
}

/** A tab's viewport in CSS pixels, for placing something over the page. Null when there is no tab. */
export const viewportOf = (records: Map<number, LookupRecord>, id: number): { width: number; height: number } | null => {
  const record = records.get(id)
  if (!record || record.view.webContents.isDestroyed()) return null
  const bounds = record.view.getBounds()
  return { width: bounds.width, height: bounds.height }
}

/**
 * A tab's web contents, for the one caller that has to ask the session about its connection.
 *
 * Narrower than handing out the record: the certificate question needs `webContents.session`, and nothing
 * else on this path should be able to reach a tab's internals through it.
 */
export const webContentsOf = (records: Map<number, LookupRecord>, id: number): WebContents | null => {
  const record = records.get(id)
  if (!record || record.view.webContents.isDestroyed()) return null
  return record.view.webContents
}

/** The OS process behind a tab, so CPU samples can be attributed to it. */
export const processIdOf = (records: Map<number, LookupRecord>, id: number): number | null => {
  const record = records.get(id)
  if (!record || record.view.webContents.isDestroyed()) return null
  try {
    return record.view.webContents.getOSProcessId()
  } catch {
    return null
  }
}

/** The tab id a process id belongs to, when it is one of ours. */
export const tabIdOfProcess = (records: Map<number, LookupRecord>, pid: number): number | null => {
  for (const record of records.values()) {
    if (processIdOf(records, record.id) === pid) return record.id
  }
  return null
}

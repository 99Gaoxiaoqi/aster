import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import {
  decodeImportedRecords,
  encodeImportedRecords,
  type ImportedVisitRecord
} from './history-import'

/**
 * Imported visits, kept in their own file.
 *
 * Not in the history store, for a reason that is about the store rather than about this feature: `append()` feeds
 * a file whose reader walks it backwards, so its line order has to be time order. An import backfills old visits
 * and breaks that assumption, and the failure would look like wrong ordering rather than like a bad write.
 *
 * The two hard conditions this file owes its readers:
 *
 *   1. A corrupted file is reported, never read as "0 records". A count of zero has to mean there was nothing
 *      there, because the alternative - "we could not read it" - is indistinguishable on screen from a feature
 *      that does nothing.
 *   2. Appending is idempotent per (url, visitedAt): running the import twice must not double every visit, and
 *      "how many times did I go there" is exactly what the address bar ranks by.
 */
export interface LoadResult {
  readonly records: readonly ImportedVisitRecord[]
  /** Non-empty means the file exists but part of it could not be used. That has to reach the screen. */
  readonly problems: readonly string[]
}

const key = (record: ImportedVisitRecord): string => `${record.url}\u0000${record.visitedAt}`

/** Pure: no file system, so the rule can be tested without a disk. */
export const combine = (
  existing: readonly ImportedVisitRecord[],
  incoming: readonly ImportedVisitRecord[]
): { records: ImportedVisitRecord[]; added: number; skipped: number } => {
  const seen = new Set(existing.map(key))
  const records = [...existing]
  let added = 0
  let skipped = 0
  for (const record of incoming) {
    const id = key(record)
    if (seen.has(id)) {
      skipped += 1
      continue
    }
    seen.add(id)
    records.push(record)
    added += 1
  }
  return { records, added, skipped }
}

/** Writes through a temporary file and renames, so a crash cannot leave half a JSONL file behind. */
const writeAtomically = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = join(dirname(path), `.${Date.now()}.tmp`)
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, path)
}

export const loadImportedHistory = (path: string): LoadResult => {
  if (!existsSync(path)) return { records: [], problems: [] }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    return { records: [], problems: [`读不出导入的历史记录：${(error as Error).message}`] }
  }
  const records = decodeImportedRecords(text)
  const lines = text.split('\n').filter((line) => line.trim() !== '').length
  const problems =
    records.length === lines
      ? []
      : [`导入的历史记录里有 ${lines - records.length} 行读不出来（共 ${lines} 行，可用 ${records.length} 条）`]
  return { records, problems }
}

export const appendImportedHistory = (
  path: string,
  incoming: readonly ImportedVisitRecord[]
): { added: number; skipped: number; problems: readonly string[] } => {
  const loaded = loadImportedHistory(path)
  const merged = combine(loaded.records, incoming)
  if (merged.added > 0) writeAtomically(path, encodeImportedRecords(merged.records))
  // The read problems are carried out even when nothing was appended: a person who runs the import twice should
  // still be told once that the file is damaged, rather than only on the run that happened to write.
  return { added: merged.added, skipped: merged.skipped, problems: loaded.problems }
}
/**
 * What the sidebar toolbar remembers between launches.
 *
 * The bar used to keep its pins in `useState(DEFAULT_PINNED)`: pinning worked, the bar redrew, and the
 * next launch was back to one button. That is the defect this file answers - "I pinned it, why is it
 * gone" - and the fix is a file, not a flag.
 *
 * Three decisions are worth stating, because each of them is a way this could quietly go wrong:
 *
 * 1. **The file is not `settings.json`.** A pin is layout, not a preference somebody chose on a settings
 *    page, and mixing it in means a settings write can overwrite it (and the reverse). Same rule
 *    `zoom-store.ts` follows for zoom levels.
 * 2. **Validation happens on the way in and on the way out.** A stored id that no longer names an action
 *    would render a button that looks live and does nothing; an id for one of the two fixed buttons
 *    would render a second copy of a button that is already there. Both are dropped before anything is
 *    written, so the file cannot accumulate rows the bar will never show.
 * 3. **A failed write is an error, not a shrug.** `zoom-store.ts` swallows write failures because a lost
 *    zoom level is cosmetic. Here the user just pinned something: if it did not reach the disk, they
 *    must be told, or the next launch silently undoes what the bar said it did.
 *
 * The file is `{ version: 1, ids }`, and a bare `[...]` array is still read - that is the migration path
 * for anything written before the object shape existed (and for a hand-written file). The next write
 * upgrades it; nothing needs to be run by hand.
 */
import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

import { ACTIONS } from '../shared/actions'
import { DEFAULT_TOOLBAR_PINS, FIXED_TOOLBAR_IDS, TOOLBAR_LIMIT } from '../shared/toolbar'
import { readJsonFile, writeJsonFileAtomic } from './store-file'

/** Bumped only when the meaning of a stored field changes, never for a cosmetic rewrite. */
const TOOLBAR_FILE_VERSION = 1

/** `electron` required lazily so a test can construct the store with an explicit path. */
const defaultFile = (): string => {
  const electron = require('electron') as typeof import('electron')
  return join(electron.app.getPath('userData'), 'toolbar.json')
}

const knownIds = (): Set<string> => new Set(ACTIONS.map((action) => action.id))

/**
 * Coerce whatever was on disk into the list the bar can actually render.
 *
 * Input shapes accepted: the current `{ version, ids }` and a bare array (older/hand-written). Anything
 * else throws, which `readJsonFile` turns into "corrupt": the file is copied aside and the profile falls
 * back to its defaults. That is on purpose - an unreadable file must not be mistaken for an empty list,
 * because "the user removed every pin" is a real state that has to survive a restart too.
 *
 * Order is preserved, first occurrence wins, and the first `TOOLBAR_LIMIT` entries are kept: a file with
 * too many rows is a stale file, not a corrupt one, and dropping the tail keeps the bar's most-used
 * buttons rather than emptying it.
 */
export const sanitizeToolbarIds = (raw: unknown): string[] => {
  const list: unknown = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null && Array.isArray((raw as { ids?: unknown }).ids)
      ? (raw as { ids: unknown[] }).ids
      : null
  if (list === null) throw new Error('toolbar.json is neither a list of ids nor { ids: [...] }')

  const known = knownIds()
  const seen = new Set<string>()
  const ids: string[] = []
  for (const entry of list as unknown[]) {
    if (typeof entry !== 'string') continue
    if (!known.has(entry)) continue
    if (FIXED_TOOLBAR_IDS.has(entry)) continue
    if (seen.has(entry)) continue
    seen.add(entry)
    ids.push(entry)
    if (ids.length === TOOLBAR_LIMIT) break
  }
  return ids
}

/** The value written to disk. Versioned so a future shape change can be told apart from this one. */
export const toolbarFileValue = (ids: readonly string[]): { version: number; ids: string[] } => ({
  version: TOOLBAR_FILE_VERSION,
  ids: [...ids]
})

/** Two lists of ids in the same order. Used to answer "nothing changed" without writing a file. */
const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((entry, index) => entry === b[index])

export class ToolbarStore {
  /** Where an unreadable toolbar file was copied, so the loss can be reported rather than discovered. */
  private corruptCopy: string | null = null

  private ids: string[]
  private readonly file: string

  constructor(file: string = defaultFile()) {
    this.file = file
    this.ids = this.load()
  }

  /**
   * Read once, through the shared layer: a corrupt file is copied aside instead of being overwritten by
   * the next save, and `corruptFile()` lets the caller say so.
   */
  private load(): string[] {
    const defaults = sanitizeToolbarIds([...DEFAULT_TOOLBAR_PINS])
    // A fixed name, and the first copy wins: a corrupt file is re-read at every launch, so a
    // timestamped copy per failure would grow one file per start until someone noticed.
    const read = readJsonFile<string[]>(this.file, (raw) => sanitizeToolbarIds(raw), defaults, {
      backup: { path: this.file + '.corrupt', keepFirst: true }
    })
    if (read.ok === 'recovered') {
      this.corruptCopy = read.backup ?? read.file
      // "Corrupt" is not "the user removed every pin": the defaults are what a fresh profile shows,
      // and the copy that was kept aside is how the loss can be reported instead of discovered.
      return defaults
    }
    // missing -> the defaults (nothing was ever saved); read -> whatever is there, including [].
    return read.ok === 'missing' ? defaults : read.value
  }

  /**
   * Throws on purpose: see decision 3 at the top of this file.
   *
   * The write happens **before** the in-memory list moves. If it throws, the store still answers with
   * what is on disk - so a failed save cannot leave this process believing something the next launch
   * will not have either. The renderer undoes its own draw from the rejected call.
   */
  private persist(next: string[]): void {
    writeJsonFileAtomic(this.file, toolbarFileValue(next))
    this.ids = next
  }

  corruptFile(): string | null {
    return this.corruptCopy
  }

  /** Every remembered pin, in display order. A copy, so a caller cannot mutate the store's list. */
  list(): string[] {
    return [...this.ids]
  }

  /** Add one pin at the end. Unknown, fixed, duplicate and over-the-limit ids leave the list unchanged. */
  pin(id: string): string[] {
    const next = sanitizeToolbarIds([...this.ids, id])
    if (sameList(next, this.ids)) return this.list()
    this.persist(next)
    return this.list()
  }

  /** Remove one pin. An id that is not pinned leaves the list unchanged and writes nothing. */
  unpin(id: string): string[] {
    if (!this.ids.includes(id)) return this.list()
    this.persist(this.ids.filter((entry) => entry !== id))
    return this.list()
  }

  /**
   * Replace the whole list in the order given - this is what a drag or a drop calls.
   *
   * The ids are sanitised rather than trusted: the renderer is the only caller today, but the same
   * argument as `sanitizeToolbarIds` applies to a channel, and a reorder built from a stale render
   * (an action removed between two launches) must not be able to reintroduce a dead id.
   */
  reorder(ids: readonly string[]): string[] {
    const next = sanitizeToolbarIds(ids)
    if (sameList(next, this.ids)) return this.list()
    this.persist(next)
    return this.list()
  }

  /** Only for tests that need to prove the file itself is gone, not just empty. */
  deleteFile(): void {
    try {
      if (existsSync(this.file)) unlinkSync(this.file)
    } catch {
      // best effort
    }
  }
}

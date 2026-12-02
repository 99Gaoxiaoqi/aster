/**
 * The session file's shape and its migration.
 *
 * `session.json` was written for years as `{ tabs: [{ url }], activeIndex }`; pinned flags, user group
 * membership and the groups themselves were added later. Deserialisation is therefore a parser, not a
 * cast: an older file has none of the new fields and must still restore, and a file written by a newer
 * build must not make this build crash on a group id it cannot draw.
 *
 * Three rules, each with a test:
 *
 *   a bare url string is a user tab - every writer before ownership meant exactly that;
 *   a `groupId` naming a group that is not in the file is cleared, because a tab pointing at a group
 *   nobody can render would disappear from every section;
 *   `activeIndex` is clamped, because an out-of-range index makes `restore()` activate the wrong tab or
 *   none at all depending on the caller.
 */

import type { TabGroupInfo } from './types'
import { sanitizeGroups } from './user-groups'

export interface SessionTab {
  readonly url: string
  readonly agent?: boolean
  /** The agent's own group label. Kept separate from `groupId`, which names a user group. */
  readonly group?: string
  readonly pinned?: boolean
  /** A user group id, or absent/empty for an ungrouped tab. */
  readonly groupId?: string
}

export interface SessionSnapshot {
  readonly tabs: SessionTab[]
  readonly groups: TabGroupInfo[]
  readonly activeIndex: number
}

/** Written into the file so a future reader can tell which parser it is looking at. */
export const SESSION_VERSION = 2

export const EMPTY_SESSION: SessionSnapshot = { tabs: [], groups: [], activeIndex: 0 }

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const parseTab = (raw: unknown): SessionTab | null => {
  if (typeof raw === 'string') return raw.trim() === '' ? null : { url: raw.trim() }
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const url = text(record.url)
  if (url === '') return null
  const tab: { -readonly [K in keyof SessionTab]: SessionTab[K] } = { url }
  if (record.agent === true) tab.agent = true
  const group = text(record.group)
  if (group !== '') tab.group = group
  if (record.pinned === true) tab.pinned = true
  const groupId = text(record.groupId)
  if (groupId !== '') tab.groupId = groupId
  return tab
}

/**
 * Read anything that claims to be a session file. Unknown fields are ignored; a non-object root is empty
 * rather than an error, because a corrupt file must cost the user their previous tabs, not the app.
 */
export const parseSession = (raw: unknown): SessionSnapshot => {
  if (typeof raw !== 'object' || raw === null) return { ...EMPTY_SESSION }
  const record = raw as Record<string, unknown>

  const groups = sanitizeGroups(record.groups)
  const knownGroup = new Set(groups.map((group) => group.id))

  const tabs: SessionTab[] = []
  if (Array.isArray(record.tabs)) {
    for (const entry of record.tabs) {
      const tab = parseTab(entry)
      if (tab === null) continue
      // A tab in a group that did not survive sanitisation is ungrouped, not invisible.
      if (tab.groupId !== undefined && !knownGroup.has(tab.groupId)) {
        const { groupId: _dropped, ...rest } = tab
        tabs.push(rest)
        continue
      }
      tabs.push(tab)
    }
  }

  const rawIndex = typeof record.activeIndex === 'number' && Number.isFinite(record.activeIndex) ? Math.trunc(record.activeIndex) : 0
  const activeIndex = tabs.length === 0 ? 0 : Math.max(0, Math.min(rawIndex, tabs.length - 1))
  return { tabs, groups, activeIndex }
}

/**
 * What to write. Explicit field by field rather than a spread: a record that grows a transient field must
 * not leak it into the file, and `undefined` keys are how a JSON file starts carrying `"field": null`.
 */
export const serializeSession = (state: SessionSnapshot): {
  version: number
  tabs: SessionTab[]
  groups: TabGroupInfo[]
  activeIndex: number
} => ({
  version: SESSION_VERSION,
  tabs: state.tabs.map((tab) => {
    const written: { -readonly [K in keyof SessionTab]: SessionTab[K] } = { url: tab.url }
    if (tab.agent === true) written.agent = true
    if (tab.group !== undefined && tab.group !== '') written.group = tab.group
    if (tab.pinned === true) written.pinned = true
    if (tab.groupId !== undefined && tab.groupId !== '') written.groupId = tab.groupId
    return written
  }),
  groups: state.groups.map((group) => ({ ...group })),
  activeIndex: state.activeIndex
})

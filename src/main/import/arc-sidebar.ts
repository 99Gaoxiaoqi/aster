/**
 * Arc's sidebar (`StorableSidebar.json`), as spaces of tabs.
 *
 * Arc keeps its sidebar beside its Chromium data, in its own format: a list of containers, one of which
 * (the one after the `global` marker) holds the profile's spaces and the items they contain. Items are
 * keyed records; a space names the containers for its pinned part and its "Today" part, and each
 * container's `childrenIds` gives the order.
 *
 * This reads only what the import needs - each space's name and the tabs on both sides of Arc's divider,
 * folders flattened in their own order - and skips the rest (easels, notes, Little Arc windows). Arc is
 * the only browser whose open tabs are not its last session's, so its spaces are how its tabs come over.
 *
 * Older files nest items by `parentID` instead of `childrenIds`; both are followed.
 */
import { dirname, join } from 'node:path'

import type { SourceIo } from './sources'
import { isObjectRecord } from './json'

export interface ArcTab {
  url: string
  title: string
}

export interface ArcSpace {
  name: string
  /** Tabs above Arc's divider. */
  pinned: ArcTab[]
  /** Tabs below it (Arc's Today). */
  today: ArcTab[]
}

export interface ArcSidebar {
  spaces: ArcSpace[]
  /** The Favorites shared by every space. */
  favorites: ArcTab[]
}

interface ArcItem {
  id?: unknown
  parentID?: unknown
  title?: unknown
  childrenIds?: unknown
  data?: unknown
}

interface ArcSpaceRecord {
  title?: unknown
  profile?: unknown
  containerIDs?: unknown
  newContainerIDs?: unknown
}

const dig = (value: unknown, path: readonly string[]): unknown => {
  let at: unknown = value
  for (const key of path) {
    if (at === undefined || at === null || typeof at !== 'object') return undefined
    const record = at as Record<string, unknown>
    at = key in record ? record[key] : undefined
  }
  return at
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []

/** Arc's keyed arrays (`[key, value, key, value…]`) as pairs. */
const pairs = (value: unknown): Array<[unknown, unknown]> => {
  if (!Array.isArray(value)) return []
  const out: Array<[unknown, unknown]> = []
  for (let index = 0; index + 1 < value.length; index += 2) out.push([value[index], value[index + 1]])
  return out
}

/** The profile a descriptor names; `{ default }` means `Default`. */
const profileDirOf = (value: unknown): string | undefined => {
  if (!isObjectRecord(value)) return undefined
  const record = value
  if ('default' in record) return 'Default'
  const directory = dig(record, ['custom', 'directoryBasename'])
  return typeof directory === 'string' ? directory : undefined
}

/** The main sidebar container: the one after `{ global: {} }`. */
const mainContainer = (containers: readonly unknown[]): Record<string, unknown> | null => {
  for (let index = 1; index < containers.length; index += 1) {
    const rawBox = containers[index]
    const previous = containers[index - 1]
    const box = isObjectRecord(rawBox) ? rawBox : null
    const afterGlobal = isObjectRecord(previous) && 'global' in previous
    if (box === null) continue
    if ((box.spaces !== undefined || box.items !== undefined) && afterGlobal) return box
  }
  return null
}

/** A space's pinned/Today container ids, from either the old `containerIDs` or the newer array. */
const containersOf = (space: ArcSpaceRecord): Map<string, string> => {
  const out = new Map<string, string>()
  for (const [label, id] of [...pairs(space.newContainerIDs), ...pairs(space.containerIDs)]) {
    if (typeof id !== 'string') continue
    const name =
      typeof label === 'string'
        ? label
        : label !== null && typeof label === 'object'
          ? Object.keys(label)[0]
          : undefined
    if (name !== undefined && !out.has(name)) out.set(name, id)
  }
  return out
}

/**
 * Read an Arc profile's sidebar, or null when Arc is not there, the file is not Arc's shape, or nothing
 * in it belongs to that profile.
 */
export const readArcSidebar = (
  chromiumRoot: string,
  profileDir: string,
  io: Pick<SourceIo, 'exists' | 'readText'>
): ArcSidebar | null => {
  const file = join(dirname(chromiumRoot), 'StorableSidebar.json')
  if (!io.exists(file)) return null
  const text = io.readText(file)
  if (text === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const containers = dig(parsed, ['sidebar', 'containers'])
  if (!Array.isArray(containers)) return null
  const box = mainContainer(containers)
  if (box === null) return null

  const items = new Map<string, ArcItem>()
  const itemRecords = Array.isArray(box.items) ? box.items : []
  for (const raw of itemRecords) {
    if (!isObjectRecord(raw) || typeof raw.id !== 'string') continue
    items.set(raw.id, raw as ArcItem)
  }
  const spaceRecords = (Array.isArray(box.spaces) ? box.spaces : []).filter(isObjectRecord)

  const seen = new Set<string>()
  const tabsOf = (rootId: string | undefined, depth = 0): ArcTab[] => {
    if (rootId === undefined || seen.has(rootId) || depth > 32) return []
    seen.add(rootId)
    const item = items.get(rootId)
    if (item === undefined) return []
    const childrenListed = strings(item.childrenIds)
    const children =
      childrenListed.length > 0
        ? childrenListed.flatMap((id) => {
            const child = items.get(id)
            return child === undefined ? [] : [child]
          })
        : [...items.values()].filter((candidate) => candidate.parentID === rootId)
    return children.flatMap((child): ArcTab[] => {
      if (!isObjectRecord(child.data)) return []
      const data = child.data
      if ('tab' in data) {
        if (!isObjectRecord(data.tab)) return []
        const tab = data.tab
        const url = typeof tab.savedURL === 'string' ? tab.savedURL : ''
        if (!/^(https?|file):/i.test(url)) return []
        const named = typeof child.title === 'string' ? child.title.trim() : ''
        const pageTitle = typeof tab.savedTitle === 'string' ? tab.savedTitle.trim() : ''
        return [{ url, title: named || pageTitle || url }]
      }
      // Folders and split views are containers: their tabs come in their own order.
      const id = typeof child.id === 'string' ? child.id : undefined
      return id === undefined ? [] : tabsOf(id, depth + 1)
    })
  }

  // The profile's Favorites container: `topAppsContainerIDs` pairs a profile with it; older files mark
  // the container itself.
  const favoritesId =
    pairs(box.topAppsContainerIDs).find(
      ([profile, id]) => typeof id === 'string' && profileDirOf(profile) === profileDir
    )?.[1] ??
    [...items.values()].find((item) => {
      if (!isObjectRecord(item.data)) return false
      const data = item.data
      const topApps = dig(data, ['itemContainer', 'containerType', 'topApps'])
      return topApps !== undefined && profileDirOf(topApps) === profileDir
    })?.id
  const favorites = tabsOf(typeof favoritesId === 'string' ? favoritesId : undefined)

  const spaces: ArcSpace[] = []
  for (const record of spaceRecords) {
    const profile = record.profile === undefined ? 'Default' : profileDirOf(record.profile)
    if (profile !== profileDir) continue
    const kinds = containersOf(record as ArcSpaceRecord)
    const name = typeof record.title === 'string' ? record.title.trim() : ''
    spaces.push({
      name,
      pinned: tabsOf(kinds.get('pinned')),
      today: tabsOf(kinds.get('unpinned'))
    })
  }
  return spaces.length > 0 || favorites.length > 0 ? { spaces, favorites } : null
}

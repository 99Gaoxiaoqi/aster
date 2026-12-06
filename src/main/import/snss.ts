/**
 * Chromium's session file (`Sessions/Session_<timestamp>`), replayed into windows and tabs.
 *
 * Format (`components/sessions/core`): the ASCII magic `SNSS`, a little-endian int32 version (3 for the
 * unencrypted files Chromium writes), then a stream of commands:
 *
 *     uint16 size        // includes the id byte
 *     uint8  id
 *     bytes  payload     // size - 1
 *
 * Payloads are either fixed structs (little-endian int32s) or `base::Pickle` (a uint32 payload-size header
 * and 4-byte-aligned fields). Sessions are append-only logs: a tab is first named and then updated, so the
 * replay has to keep state per tab and per window and only materialise at the end. A command that names a
 * tab/window not seen before creates it, because the file may start mid-life after a crash.
 *
 * A truncated tail is the normal case (the browser was killed mid-write): parsing stops there and keeps
 * everything before it. A malformed single command is skipped, not fatal: one bad record must not cost
 * the other fifty tabs.
 *
 * Everything here is pure buffer work, so the tests can build a session byte by byte.
 */

export interface SessionGroup {
  /** Stable within this parse; tabs sharing a group share this key. */
  key: string
  title: string
  /** `tab_groups::TabGroupColorId`'s value (0 grey … 8 orange); the caller maps it to this app's palette. */
  colorIndex: number
}

export interface SessionTab {
  url: string
  title: string
  pinned: boolean
  group?: SessionGroup
}

export interface SessionWindow {
  tabs: SessionTab[]
  /** Index into `tabs` of the selected tab, clamped to the list. */
  activeIndex: number
}

// Command ids, from `session_service_commands.cc`.
const TAB_NAVIGATION_PATH_PRUNED_FROM_BACK = 5
const UPDATE_TAB_NAVIGATION = 6
const SET_SELECTED_NAVIGATION_INDEX = 7
const SET_SELECTED_TAB_IN_INDEX = 8
const SET_WINDOW_TYPE = 9
const TAB_NAVIGATION_PATH_PRUNED_FROM_FRONT = 11
const SET_PINNED_STATE = 12
const TAB_CLOSED = 16
const WINDOW_CLOSED = 17
const SET_TAB_WINDOW = 0
const SET_TAB_INDEX_IN_WINDOW = 2
const TAB_NAVIGATION_PATH_PRUNED = 24
const SET_TAB_GROUP = 25
const SET_TAB_GROUP_METADATA_2 = 27

const TYPE_NORMAL = 0

/** How many `TabGroupColorId` values Chromium defines; an out-of-range value falls back to 0. */
const GROUP_COLOR_COUNT = 9

interface TabRecord {
  windowId?: number
  index: number
  navigations: Map<number, { url: string; title: string }>
  selectedNavigation: number
  pinned: boolean
  closed: boolean
  groupKey?: string
}

interface WindowRecord {
  selectedTabIndex: number
  type: number
  closed: boolean
}

const tokenOf = (high: bigint, low: bigint): string => `${high.toString(16)}:${low.toString(16)}`

const align = (n: number): number => (n + 3) & ~3

class PickleReader {
  private offset = 4 // the uint32 payload-size header
  constructor(private readonly buf: Buffer) {}

  int32(): number {
    const value = this.buf.readInt32LE(this.offset)
    this.offset += 4
    return value
  }

  uint32(): number {
    const value = this.buf.readUInt32LE(this.offset)
    this.offset += 4
    return value
  }

  uint64(): bigint {
    const value = this.buf.readBigUInt64LE(this.offset)
    this.offset += 8
    return value
  }

  string(): string {
    const length = this.int32()
    if (length < 0) throw new Error('negative string length')
    const value = this.buf.toString('utf8', this.offset, this.offset + length)
    this.offset += align(length)
    return value
  }

  string16(): string {
    const chars = this.int32()
    if (chars < 0) throw new Error('negative string16 length')
    const bytes = chars * 2
    const value = this.buf.toString('utf16le', this.offset, this.offset + bytes)
    this.offset += align(bytes)
    return value
  }
}

/** Drop a range of navigations, renumbering what follows; the selected index follows its entry. */
const pruneNavigations = (tab: TabRecord, index: number, count: number): void => {
  const entries = [...tab.navigations.entries()].sort((a, b) => a[0] - b[0])
  tab.navigations.clear()
  for (const [position, navigation] of entries) {
    if (position < index) tab.navigations.set(position, navigation)
    else if (position >= index + count) tab.navigations.set(position - count, navigation)
  }
  if (tab.selectedNavigation >= index + count) tab.selectedNavigation -= count
  else if (tab.selectedNavigation >= index) tab.selectedNavigation = Math.max(0, index - 1)
}

const isOpenable = (url: string): boolean => /^(https?|file):/i.test(url)

/**
 * Replay a session file. Throws only when the file is not a session at all (bad magic or version); a
 * truncated or partly malformed file returns what could be read.
 */
export const parseSnss = (buf: Buffer): SessionWindow[] => {
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'SNSS') throw new Error('Not a session file')
  const version = buf.readInt32LE(4)
  if (version !== 3) throw new Error(`Unsupported session file version ${version}`)

  const tabs = new Map<number, TabRecord>()
  const windows = new Map<number, WindowRecord>()
  const groupMetadata = new Map<string, { title: string; colorIndex: number }>()

  const tabOf = (id: number): TabRecord => {
    const found = tabs.get(id)
    if (found !== undefined) return found
    const made: TabRecord = {
      index: 0,
      navigations: new Map(),
      selectedNavigation: -1,
      pinned: false,
      closed: false
    }
    tabs.set(id, made)
    return made
  }
  const windowOf = (id: number): WindowRecord => {
    const found = windows.get(id)
    if (found !== undefined) return found
    const made: WindowRecord = { selectedTabIndex: 0, type: TYPE_NORMAL, closed: false }
    windows.set(id, made)
    return made
  }

  let offset = 8
  while (offset + 2 <= buf.length) {
    const size = buf.readUInt16LE(offset)
    offset += 2
    if (size === 0 || offset + size > buf.length) break // truncated tail (browser killed mid-write)
    const id = buf.readUInt8(offset)
    const payload = buf.subarray(offset + 1, offset + size)
    offset += size
    try {
      switch (id) {
        case SET_TAB_WINDOW: {
          const windowId = payload.readInt32LE(0)
          tabOf(payload.readInt32LE(4)).windowId = windowId
          windowOf(windowId)
          break
        }
        case SET_TAB_INDEX_IN_WINDOW:
          tabOf(payload.readInt32LE(0)).index = payload.readInt32LE(4)
          break
        case UPDATE_TAB_NAVIGATION: {
          const reader = new PickleReader(payload)
          const tabId = reader.int32()
          const navigationIndex = reader.int32()
          const url = reader.string()
          const title = reader.string16()
          tabOf(tabId).navigations.set(navigationIndex, { url, title })
          break
        }
        case SET_SELECTED_NAVIGATION_INDEX:
          tabOf(payload.readInt32LE(0)).selectedNavigation = payload.readInt32LE(4)
          break
        case SET_SELECTED_TAB_IN_INDEX:
          windowOf(payload.readInt32LE(0)).selectedTabIndex = payload.readInt32LE(4)
          break
        case SET_WINDOW_TYPE:
          windowOf(payload.readInt32LE(0)).type = payload.readInt32LE(4)
          break
        case SET_PINNED_STATE:
          tabOf(payload.readInt32LE(0)).pinned = payload.readUInt8(4) !== 0
          break
        case TAB_CLOSED:
          tabOf(payload.readInt32LE(0)).closed = true
          break
        case WINDOW_CLOSED:
          windowOf(payload.readInt32LE(0)).closed = true
          break
        case TAB_NAVIGATION_PATH_PRUNED:
          pruneNavigations(tabOf(payload.readInt32LE(0)), payload.readInt32LE(4), payload.readInt32LE(8))
          break
        case TAB_NAVIGATION_PATH_PRUNED_FROM_BACK: {
          const tab = tabOf(payload.readInt32LE(0))
          const keep = payload.readInt32LE(4)
          for (const position of [...tab.navigations.keys()]) if (position >= keep) tab.navigations.delete(position)
          break
        }
        case TAB_NAVIGATION_PATH_PRUNED_FROM_FRONT:
          pruneNavigations(tabOf(payload.readInt32LE(0)), 0, payload.readInt32LE(4))
          break
        case SET_TAB_GROUP: {
          // TabGroupPayload: int32 tab_id, 4 bytes padding, uint64 high, uint64 low, bool has_group.
          const tab = tabOf(payload.readInt32LE(0))
          if (payload.readUInt8(24) !== 0) {
            tab.groupKey = tokenOf(payload.readBigUInt64LE(8), payload.readBigUInt64LE(16))
          } else {
            delete tab.groupKey
          }
          break
        }
        case SET_TAB_GROUP_METADATA_2: {
          // Pickle: uint64 high, uint64 low, string16 title, uint32 color.
          const reader = new PickleReader(payload)
          const key = tokenOf(reader.uint64(), reader.uint64())
          const title = reader.string16()
          const colorIndex = reader.uint32()
          groupMetadata.set(key, { title, colorIndex: colorIndex < GROUP_COLOR_COUNT ? colorIndex : 0 })
          break
        }
        default:
          // A command this build does not know: its tabs are not lost, only this update is.
          break
      }
    } catch {
      // A malformed command loses itself, not the rest of the session.
    }
  }

  const groupIds = new Map<string, string>()
  const groupOf = (key: string | undefined): SessionGroup | undefined => {
    if (key === undefined) return undefined
    let id = groupIds.get(key)
    if (id === undefined) {
      id = `group-${groupIds.size + 1}`
      groupIds.set(key, id)
    }
    const metadata = groupMetadata.get(key)
    return { key: id, title: metadata?.title ?? '', colorIndex: metadata?.colorIndex ?? 0 }
  }

  const windowsOut: SessionWindow[] = []
  for (const [windowId, record] of windows) {
    if (record.closed || record.type !== TYPE_NORMAL) continue
    const ordered = [...tabs.values()]
      .filter((tab) => tab.windowId === windowId && !tab.closed)
      .sort((a, b) => a.index - b.index)
      .flatMap((tab): Array<SessionTab & { index: number }> => {
        const selected =
          tab.navigations.get(tab.selectedNavigation) ??
          tab.navigations.get(Math.max(...tab.navigations.keys()))
        if (selected === undefined || !isOpenable(selected.url)) return []
        // A pinned tab is in no group (Chrome's own rule).
        const group = tab.pinned ? undefined : groupOf(tab.groupKey)
        return [
          {
            url: selected.url,
            title: selected.title,
            pinned: tab.pinned,
            ...(group === undefined ? {} : { group }),
            index: tab.index
          }
        ]
      })
    if (ordered.length === 0) continue
    const activeIndex = Math.max(
      0,
      ordered.findIndex((tab) => tab.index === record.selectedTabIndex)
    )
    windowsOut.push({
      activeIndex: activeIndex >= ordered.length ? ordered.length - 1 : activeIndex,
      tabs: ordered.map(({ index: _index, ...tab }) => tab)
    })
  }
  return windowsOut
}

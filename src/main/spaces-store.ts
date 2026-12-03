/**
 * Spaces and pins on disk.
 *
 * A **space** is a named container the user switches between; it owns a list of tabs and a colour. A
 * **pin** is a tab the user wants one click away. Both live in one file because they are the same kind
 * of thing - small user-made structures that must survive a restart - and because two files would mean
 * two write procedures, and the second one is where the atomic rename gets forgotten.
 *
 * Three rules the shape enforces, each with a plausible alternative that was rejected:
 *
 *   Ids are generated here, not accepted from the caller. A space id arriving over IPC is a string a
 *   renderer chose, and two renderers choosing `1` is a bug that only shows up when both spaces exist.
 *
 *   A space name may repeat; a space **id** may not. Renaming a space to an existing name is a
 *   reasonable thing to want, and refusing it would be the store inventing a rule the user never asked
 *   for. Ids are internal, so uniqueness there costs nothing and prevents every lookup ambiguity.
 *
 *   The last space cannot be removed. A browser with zero spaces is a state the UI cannot render, and
 *   "you are in space -1" is worse than refusing a click. Removing the *active* space is allowed only
 *   when another one exists, and then the first remaining space becomes active.
 *
 * Tab urls are stored as plain strings, hrefs the browser gave us. They are not validated as http(s)
 * here: a space may legitimately hold `aster://history`, and the decision about what a url means belongs
 * to the browser, not to the store that remembers it.
 */
import { existsSync, unlinkSync } from 'node:fs'

import { readJsonFile, writeJsonFileAtomic } from './store-file'
import { join } from 'node:path'
import { DEFAULT_PROFILE_ID, keptProfileId } from '../shared/profiles'

export interface Space {
  id: string
  name: string
  /** One of `SPACE_COLOURS`; anything else is replaced on load rather than refused. */
  colour: string
  /** Tabs this space held last time it was active, in order. */
  tabs: string[]
  /** Where the active tab was, as an index into `tabs`. */
  activeIndex: number
  /**
   * The profile this space browses in. Absent in a file written before profiles existed, and read as
   * Default: every tab that file remembers was opened in Default's session.
   */
  profileId: string
}

/** Whether a space may name this profile. Default always may; another id only while it exists. */
export type ProfileExists = (id: string) => boolean

const onlyDefaultProfile: ProfileExists = (id) => id === DEFAULT_PROFILE_ID

export interface Pin {
  id: string
  url: string
  title: string
}

export interface SpacesState {
  spaces: Space[]
  activeSpaceId: string
  pins: Pin[]
}

/** Six, and all of them are palette colours the shell already paints with. */
export const SPACE_COLOURS = ['sky', 'mint', 'iris', 'amber', 'rose', 'slate'] as const

const MAX_SPACES = 24
const MAX_PINS = 48
const MAX_TABS_PER_SPACE = 200
const MAX_NAME = 40
const MAX_URL = 2048

const defaultFile = (): string => {
  const electron = require('electron') as typeof import('electron')
  return join(electron.app.getPath('userData'), 'spaces.json')
}

const asName = (value: unknown, fallback: string): string => {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim().replace(/[\u0000-\u001f]/g, '')
  if (trimmed === '') return fallback
  return trimmed.slice(0, MAX_NAME)
}

const asColour = (value: unknown): string =>
  typeof value === 'string' && (SPACE_COLOURS as readonly string[]).includes(value) ? value : SPACE_COLOURS[0]

const asUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > MAX_URL) return null
  if (/[\u0000-\u001f]/.test(trimmed)) return null
  return trimmed
}

const asId = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  if (!/^[a-z0-9-]{1,40}$/.test(value)) return null
  return value
}

/**
 * Read whatever is on disk into something usable.
 *
 * The failure this prevents is specific: a hand-edited or half-written file must not be able to produce
 * two spaces with one id, an active space that does not exist, or a tab list of two hundred thousand
 * entries. Each is repaired locally rather than by throwing the file away - losing a user's spaces
 * because one name is missing is a worse answer than fixing the name.
 */
export const sanitizeSpacesReport = (
  raw: unknown,
  profileExists: ProfileExists = onlyDefaultProfile
): { state: SpacesState; repaired: string[]; unknown: string[] } => {
  const source = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const repaired: string[] = []
  const unknown = Object.keys(source).filter((key) => key !== "spaces" && key !== "activeSpaceId" && key !== "pins")
  const seen = new Set<string>()
  const spaces: Space[] = []

  if (Array.isArray(source.spaces)) {
    for (const entry of source.spaces) {
      if (spaces.length >= MAX_SPACES) break
      if (typeof entry !== "object" || entry === null) { repaired.push(`spaces[${spaces.length}]: not an object`); continue }
      const record = entry as Record<string, unknown>
      const id = asId(record.id)
      if (id === null || seen.has(id)) { repaired.push(`spaces[${spaces.length}]: ${id === null ? "no usable id" : "duplicate id " + id}`); continue }
      seen.add(id)

      const tabs: string[] = []
      let droppedTabs = 0
      if (Array.isArray(record.tabs)) {
        for (const url of record.tabs) {
          if (tabs.length >= MAX_TABS_PER_SPACE) break
          const clean = asUrl(url)
          if (clean !== null) tabs.push(clean)
          else droppedTabs += 1
        }
        if (record.tabs.length > tabs.length + droppedTabs) {
          // The limit was reached: the rest were not read at all, and that is a different fact from
          // "these entries were unusable".
          repaired.push(`${id}: ${record.tabs.length - tabs.length - droppedTabs} tabs beyond the limit of ${MAX_TABS_PER_SPACE}`)
        }
        if (droppedTabs > 0) repaired.push(`${id}: ${droppedTabs} tabs were not urls`)
      }
      const rawIndex = record.activeIndex
      const activeIndex =
        typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0
          ? Math.min(rawIndex, Math.max(0, tabs.length - 1))
          : 0
      if (typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex !== activeIndex) {
        // Clamped rather than rejected: the index is a position in a list, and the list is what changed.
        repaired.push(`${id}: activeIndex ${rawIndex} clamped to ${activeIndex}`)
      }
      const name = asName(record.name, 'Space ' + (spaces.length + 1))
      const colour = asColour(record.colour)
      if (typeof record.name === 'string' && name !== record.name) repaired.push(`${id}: name not usable`)
      if (typeof record.colour === 'string' && colour !== record.colour) repaired.push(`${id}: colour not in the palette`)

      // A file from before profiles has no `profileId`, and that is the migration: every one of its tabs
      // was opened in Default's session, so the space starts there. A profile the user has since deleted
      // is the same case - the space lands in Default rather than pointing at nothing.
      const profileId = keptProfileId(record.profileId, profileExists)
      if (record.profileId !== undefined && profileId !== record.profileId) {
        repaired.push(`${id}: profile ${String(record.profileId)} is gone; moved to Default`)
      }

      spaces.push({ id, name, colour, tabs, activeIndex, profileId })
    }
  }

  if (spaces.length === 0)
    spaces.push({
      id: 'default',
      name: 'Space 1',
      colour: SPACE_COLOURS[0],
      tabs: [],
      activeIndex: 0,
      profileId: DEFAULT_PROFILE_ID
    })

  const requestedActive = asId(source.activeSpaceId)
  // `spaces` is guaranteed non-empty by the line above, but the compiler cannot see that, and asserting
  // it with `!` would be the one place this file lies. Reading it through the same helper keeps it honest.
  const firstSpace = spaces[0] as Space
  const activeSpaceId = requestedActive !== null && seen.has(requestedActive) ? requestedActive : firstSpace.id

  const pins: Pin[] = []
  const pinUrls = new Set<string>()
  if (Array.isArray(source.pins)) {
    for (const entry of source.pins) {
      if (pins.length >= MAX_PINS) break
      if (typeof entry !== 'object' || entry === null) { repaired.push(`pins[${pins.length}]: not an object`); continue }
      const record = entry as Record<string, unknown>
      const id = asId(record.id)
      const url = asUrl(record.url)
      if (id === null || url === null || pinUrls.has(url)) {
        repaired.push(`pins[${pins.length}]: ${id === null ? 'no usable id' : url === null ? 'url is not a page' : 'duplicate url ' + url}`)
        continue
      }
      pinUrls.add(url)
      pins.push({ id, url, title: asName(record.title, url).slice(0, MAX_NAME) })
    }
  }

  return { state: { spaces, activeSpaceId, pins }, repaired, unknown }
}

/**
 * The state only, for callers that do not report.
 *
 * Kept as a thin wrapper so the signature every existing caller and test uses does not change; the
 * reporting version is what the store itself calls, because a repair nobody sees is the failure this
 * whole change exists to stop.
 */
export const sanitizeSpaces = (raw: unknown, profileExists: ProfileExists = onlyDefaultProfile): SpacesState =>
  sanitizeSpacesReport(raw, profileExists).state

const clone = (state: SpacesState): SpacesState => ({
  spaces: state.spaces.map((space) => ({ ...space, tabs: [...space.tabs] })),
  activeSpaceId: state.activeSpaceId,
  pins: state.pins.map((pin) => ({ ...pin })),
})

export class SpacesStore {
  /** Where an unreadable spaces file was moved; a caller can report it instead of showing an empty bar. */
  private corruptCopy: string | null = null

  corruptFile(): string | null {
    return this.corruptCopy
  }

  private data: SpacesState
  private readonly file: string
  private counter = 0

  constructor(
    file: string = defaultFile(),
    private readonly profileExists: ProfileExists = onlyDefaultProfile
  ) {
    this.file = file
    this.data = this.load()
  }

  /**
   * Read through the shared file layer, which copies an unreadable file aside before falling back. Without
   * that copy the next save would overwrite the only version of the tab lists somebody may want back.
   */
  private load(): SpacesState {
    // The repair list is captured here and printed at the end of the read, not inside the callback: a
    // callback that logs is a callback that can log several times for one file, and the line is about
    // the file, not about the field.
    let repaired: string[] = []
    let unknown: string[] = []
    const read = readJsonFile<SpacesState>(this.file, (raw) => {
      const parsed = sanitizeSpacesReport(raw, this.profileExists)
      repaired = parsed.repaired
      unknown = parsed.unknown
      return parsed.state
    }, sanitizeSpaces({}, this.profileExists))
    if (read.ok === 'recovered') this.corruptCopy = read.backup ?? read.file
    if (repaired.length > 0) console.warn(`[spaces] ${this.file}: repaired ${repaired.length} - ${repaired.join('; ')}`)
    if (unknown.length > 0) console.warn(`[spaces] ${this.file}: dropped unknown keys - ${unknown.join(', ')}`)
    return read.value
  }

  private write(): void {
    try {
      writeJsonFileAtomic(this.file, this.data)
    } catch {
      // A space that cannot be written must not take the window down with it.
    }
  }

  /**
   * Ids are time-ordered and counter-suffixed, so two calls in the same millisecond still differ.
   * Exported shape is checked again by `asId`, which is why this alphabet is restricted.
   */
  private nextId(prefix: string): string {
    this.counter += 1
    return prefix + '-' + Date.now().toString(36) + '-' + this.counter.toString(36)
  }

  state(): SpacesState {
    return clone(this.data)
  }

  /** The active space; the invariant "there is always at least one" is kept by `sanitizeSpaces`. */
  activeSpace(): Space {
    const found = this.data.spaces.find((space) => space.id === this.data.activeSpaceId)
    return found ?? (this.data.spaces[0] as Space)
  }

  create(name?: string, colour?: string, profileId: string = DEFAULT_PROFILE_ID): Space {
    const space: Space = {
      id: this.nextId('space'),
      name: asName(name, 'Space ' + (this.data.spaces.length + 1)),
      colour: asColour(colour),
      tabs: [],
      activeIndex: 0,
      profileId: keptProfileId(profileId, this.profileExists)
    }
    this.data.spaces = [...this.data.spaces, space].slice(-MAX_SPACES)
    this.write()
    return { ...space, tabs: [] }
  }

  rename(id: string, name: string): Space | null {
    const space = this.data.spaces.find((entry) => entry.id === id)
    if (space === undefined) return null
    space.name = asName(name, space.name)
    this.write()
    return { ...space, tabs: [...space.tabs] }
  }

  /** False when the id is unknown **or** when it is the last space - both mean "nothing removed". */
  remove(id: string): boolean {
    if (this.data.spaces.length <= 1) return false
    const index = this.data.spaces.findIndex((space) => space.id === id)
    if (index === -1) return false

    this.data.spaces.splice(index, 1)
    // `remove` refuses when only one space is left, so after the splice there is always one to fall
    // back to; the cast records that reasoning instead of leaving it to a comment nobody reads.
    if (this.data.activeSpaceId === id) this.data.activeSpaceId = (this.data.spaces[0] as Space).id
    this.write()
    return true
  }

  /** Returns the active id after the switch, or null when the target does not exist. */
  activate(id: string): string | null {
    if (!this.data.spaces.some((space) => space.id === id)) return null
    this.data.activeSpaceId = id
    this.write()
    return id
  }

  /** The profile a space browses in; Default for an unknown id (the invariant every reader relies on). */
  profileOf(id: string): string {
    const space = this.data.spaces.find((entry) => entry.id === id)
    return space?.profileId ?? DEFAULT_PROFILE_ID
  }

  /**
   * Move one space to a profile.
   *
   * The tabs already open keep the session they were created in; the caller reopens them (the space bar
   * does, after remembering its urls), because a page cannot change session mid-life.
   */
  setProfile(id: string, profileId: string): Space | null {
    if (!this.profileExists(profileId)) return null
    const space = this.data.spaces.find((entry) => entry.id === id)
    if (space === undefined) return null
    if (space.profileId === profileId) return { ...space, tabs: [...space.tabs] }
    space.profileId = profileId
    this.write()
    return { ...space, tabs: [...space.tabs] }
  }

  /**
   * Move every space of a removed profile back to Default. Returns how many moved.
   *
   * Called before the caller's profile list stops naming it: a space must never point at a profile that
   * does not exist, and this is the only place that guarantee is kept for the whole list at once.
   */
  removeProfile(profileId: string): number {
    if (profileId === DEFAULT_PROFILE_ID) return 0
    let moved = 0
    for (const space of this.data.spaces) {
      if (space.profileId === profileId) {
        space.profileId = DEFAULT_PROFILE_ID
        moved += 1
      }
    }
    if (moved > 0) this.write()
    return moved
  }

  /** How many spaces a profile holds; the Profile settings row's number. */
  countInProfile(profileId: string): number {
    return this.data.spaces.filter((space) => space.profileId === profileId).length
  }

  /**
   * Remember what a space was showing.
   *
   * Called when switching away. Unknown urls are dropped rather than stored, because a space whose tab
   * list contains `undefined` will fail to reopen the whole group, not just that entry.
   */
  remember(id: string, tabs: readonly string[], activeIndex: number): Space | null {
    const space = this.data.spaces.find((entry) => entry.id === id)
    if (space === undefined) return null

    const clean: string[] = []
    for (const url of tabs) {
      if (clean.length >= MAX_TABS_PER_SPACE) break
      const value = asUrl(url)
      if (value !== null) clean.push(value)
    }
    space.tabs = clean
    space.activeIndex = Number.isInteger(activeIndex) && activeIndex >= 0 ? Math.min(activeIndex, Math.max(0, clean.length - 1)) : 0
    this.write()
    return { ...space, tabs: [...space.tabs] }
  }

  addPin(url: string, title: string): Pin | null {
    const cleanUrl = asUrl(url)
    if (cleanUrl === null) return null
    if (this.data.pins.some((pin) => pin.url === cleanUrl)) return null
    if (this.data.pins.length >= MAX_PINS) return null

    const pin: Pin = { id: this.nextId('pin'), url: cleanUrl, title: asName(title, cleanUrl).slice(0, MAX_NAME) }
    this.data.pins = [...this.data.pins, pin]
    this.write()
    return { ...pin }
  }

  removePin(id: string): boolean {
    const before = this.data.pins.length
    this.data.pins = this.data.pins.filter((pin) => pin.id !== id)
    if (this.data.pins.length === before) return false
    this.write()
    return true
  }

  /** Tests only: prove the file itself is gone, not merely empty. */
  deleteFile(): void {
    try {
      if (existsSync(this.file)) unlinkSync(this.file)
    } catch {
      // best effort
    }
  }
}

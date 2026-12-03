import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import { readJsonFile, writeJsonFileAtomic } from './store-file'
import {
  DEFAULT_PROFILE_ID,
  MAX_PROFILES,
  defaultProfile,
  sanitizeProfilesReport,
  withProfileAdded,
  withProfileRemoved,
  withProfileRenamed,
  type Profile,
  type ProfilesState
} from '../shared/profiles'

const defaultFile = (): string => {
  const electron = require('electron') as typeof import('electron')
  return join(electron.app.getPath('userData'), 'profiles.json')
}

interface ProfilesFile extends ProfilesState {
  version?: number
}

/**
 * The profiles (`profiles.json`): Default first, always, then the ones made since.
 *
 * A profile carries a name and nothing else this phase: its browsing data lives in its session and its
 * own files, not in this record. The store's job is the list's state machine - Default cannot be removed,
 * ids are made here, a repeated id is not a second profile - because every other profile surface trusts
 * that list to be well formed.
 */
export class ProfileStore {
  private data: Profile[]
  private readonly file: string

  constructor(file: string = defaultFile()) {
    this.file = file
    this.data = this.load()
  }

  private load(): Profile[] {
    const read = readJsonFile<ProfilesFile>(
      this.file,
      (raw) => {
        const parsed = sanitizeProfilesReport(raw)
        if (parsed.repaired.length > 0) {
          console.warn(`[profiles] ${this.file}: repaired ${parsed.repaired.length} - ${parsed.repaired.join('; ')}`)
        }
        return { version: 1, profiles: parsed.state.profiles }
      },
      { version: 1, profiles: [defaultProfile()] }
    )
    return read.value.profiles
  }

  private write(): void {
    try {
      writeJsonFileAtomic(this.file, { version: 1, profiles: this.data })
    } catch (error) {
      // A settings-level list that cannot be written must not take the window down; the caller sees the
      // in-memory result, and the next successful write is the whole file.
      console.error('[profiles] could not write', error)
    }
  }

  list(): Profile[] {
    return this.data.map((profile) => ({ ...profile }))
  }

  get(id: string): Profile | undefined {
    const found = this.data.find((profile) => profile.id === id)
    return found === undefined ? undefined : { ...found }
  }

  /** Whether profile `id` exists. Default always does, even if a hand-edited file tried to say otherwise. */
  has(id: string): boolean {
    return id === DEFAULT_PROFILE_ID || this.data.some((profile) => profile.id === id)
  }

  /** A new profile at the end; null when the list is full or the name cannot make one. */
  create(name: string): Profile | null {
    if (this.data.length >= MAX_PROFILES) return null
    let id = randomUUID()
    while (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || this.has(id)) id = randomUUID()
    const next = withProfileAdded(this.data, id, name, Date.now())
    const added = next.at(-1)
    if (added === undefined || added.id === this.data.at(-1)?.id) return null
    this.data = next
    this.write()
    return { ...added }
  }

  rename(id: string, name: string): Profile | null {
    if (id === DEFAULT_PROFILE_ID) {
      // Default can be renamed like any other; only its identity is reserved.
    } else if (!this.has(id)) return null
    this.data = withProfileRenamed(this.data, id, name)
    this.write()
    return this.get(id) ?? null
  }

  /** Take a profile out of the list (never Default); false when it cannot go. */
  remove(id: string): boolean {
    const next = withProfileRemoved(this.data, id)
    if (next === null) return false
    this.data = next
    this.write()
    return true
  }

  flush(): void {
    this.write()
  }
}

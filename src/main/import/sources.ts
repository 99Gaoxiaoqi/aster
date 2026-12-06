/**
 * Finding Chromium-family browsers and their profiles on this machine.
 *
 * Pure in its inputs (environment, platform, a directory lister, a file reader) so the paths and the
 * Local State rules are testable without anyone's real browser. The worker supplies the live ones.
 *
 * The profile list comes from `Local State` → `profile.info_cache`, in the browser's own order. That
 * file is what Chromium itself uses for the avatar menu, so a profile someone made is listed even when
 * its directory is not named `Profile <n>`.
 */
import { join } from 'node:path'

import type { ImportProfileInfo, ImportSourceId, ImportSourceInfo } from '../../shared/import'

export interface SourceBrowser {
  id: ImportSourceId
  name: string
  /** The Chromium user data directory (the one holding `Local State`). */
  root: string
  /** The Windows image name, for "is it running"; absent when it is unknown. */
  process?: string
}

export interface SourceEnv {
  LOCALAPPDATA?: string
  APPDATA?: string
}

/** The pieces of the filesystem the detection touches, injected so tests can be a fixture. */
export interface SourceIo {
  exists: (path: string) => boolean
  readText: (path: string) => string | null
  readdir: (dir: string) => string[]
  mtime: (path: string) => number
}

const safeReaddir = (dir: string): string[] => {
  try {
    return require('node:fs').readdirSync(dir) as string[]
  } catch {
    return []
  }
}

const win32Catalogue = (env: SourceEnv, readdir: (dir: string) => string[]): SourceBrowser[] => {
  const local = env.LOCALAPPDATA ?? ''
  const roaming = env.APPDATA ?? ''
  if (local === '' && roaming === '') return []

  const list: SourceBrowser[] = [
    { id: 'chrome', name: 'Google Chrome', root: join(local, 'Google', 'Chrome', 'User Data'), process: 'chrome.exe' },
    { id: 'edge', name: 'Microsoft Edge', root: join(local, 'Microsoft', 'Edge', 'User Data'), process: 'msedge.exe' },
    {
      id: 'brave',
      name: 'Brave',
      root: join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'),
      process: 'brave.exe'
    },
    { id: 'vivaldi', name: 'Vivaldi', root: join(local, 'Vivaldi', 'User Data'), process: 'vivaldi.exe' },
    { id: 'dia', name: 'Dia', root: join(local, 'Dia', 'User Data'), process: 'Dia.exe' }
  ]

  // Arc ships from the Microsoft Store on Windows: its data sits under a versioned package folder.
  const packages = join(local, 'Packages')
  const arcPackage = readdir(packages).find((name) => name.startsWith('TheBrowserCompany.Arc_'))
  if (arcPackage !== undefined) {
    list.splice(2, 0, {
      id: 'arc',
      name: 'Arc',
      root: join(packages, arcPackage, 'LocalCache', 'Local', 'Arc', 'User Data'),
      process: 'Arc.exe'
    })
  }

  return list.filter((browser) => browser.root !== '' && browser.root !== '\\')
}

/**
 * The browsers this platform can read, whether or not they are installed. Arc is only listed when its
 * Store package exists, because a path with no package name cannot be guessed.
 */
export const browserCatalogue = (
  env: SourceEnv,
  platform: NodeJS.Platform = process.platform,
  readdir: (dir: string) => string[] = safeReaddir
): SourceBrowser[] => (platform === 'win32' ? win32Catalogue(env, readdir) : [])

/** Local State's profile list, or null when the file is missing or not Chromium's. */
export const parseLocalStateProfiles = (text: string): ImportProfileInfo[] | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || !('profile' in parsed)) return null
  const profile = parsed.profile
  if (typeof profile !== 'object' || profile === null) return null
  if (!('info_cache' in profile)) return null
  const cache = profile.info_cache
  if (typeof cache !== 'object' || cache === null || Array.isArray(cache)) return null
  const order = 'profiles_order' in profile ? profile.profiles_order : undefined
  const entries = cache as Record<string, unknown>
  const dirs = Array.isArray(order)
    ? order.filter((entry): entry is string => typeof entry === 'string' && entry in entries)
    : Object.keys(entries)
  return dirs.map((dir) => {
    const record = entries[dir]
    let name = dir
    if (typeof record === 'object' && record !== null && 'name' in record && typeof record.name === 'string') {
      name = record.name.trim() || dir
    }
    return { dir, name, lastUsed: 0 }
  })
}

/** The newest thing a browser wrote in a profile, so "most recently used" is a fact rather than a guess. */
const lastUsedOf = (profile: string, io: SourceIo): number =>
  Math.max(
    0,
    ...['', 'History', 'Preferences', 'Sessions'].map((file) => io.mtime(join(profile, file)))
  )

/**
 * Every profile under one browser's user data root.
 *
 * Falls back to the directories Chromium names (`Default`, `Profile N`) when Local State is missing, so a
 * browser whose Local State is momentarily unreadable still offers what it has. Hidden and non-profile
 * folders (`Crashpad`, `ShaderCache`, `System Profile`) are not offered: they hold no browsing data.
 */
export const listSourceProfiles = (root: string, io: SourceIo): ImportProfileInfo[] => {
  const state = io.readText(join(root, 'Local State'))
  const fromState = state === null ? null : parseLocalStateProfiles(state)
  const dirs =
    fromState !== null
      ? fromState.filter((profile) => io.exists(join(root, profile.dir)))
      : io
          .readdir(root)
          .filter((dir) => dir === 'Default' || /^Profile \d+$/.test(dir))
          .map((dir) => ({ dir, name: dir, lastUsed: 0 }))
  return dirs.map((profile) => ({ ...profile, lastUsed: lastUsedOf(join(root, profile.dir), io) }))
}

/**
 * The browsers that are installed (their root and Local State exist) and have at least one profile,
 * with the one used most recently first. An installed browser with no readable profile is left out:
 * a row that cannot offer anything is a promise the next screen cannot keep.
 */
export const detectSources = (
  env: SourceEnv,
  io: SourceIo,
  platform: NodeJS.Platform = process.platform,
  isRunning: (image: string | undefined) => boolean = () => false
): ImportSourceInfo[] => {
  return browserCatalogue(env, platform, io.readdir)
    .filter((browser) => io.exists(join(browser.root, 'Local State')))
    .map((browser) => {
      const profiles = listSourceProfiles(browser.root, io)
      return {
        id: browser.id,
        name: browser.name,
        profiles,
        running: isRunning(browser.process)
      }
    })
    .filter((source) => source.profiles.length > 0)
    .sort(
      (a, b) =>
        Math.max(0, ...b.profiles.map((profile) => profile.lastUsed)) -
        Math.max(0, ...a.profiles.map((profile) => profile.lastUsed))
    )
}

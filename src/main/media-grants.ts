/**
 * The two permissions a media command can need, and the memory of "always" for each.
 *
 * Running yt-dlp/ffmpeg here is never inside an OS sandbox (Windows and Linux have no such thing a
 * program can be wrapped in, and this build does not implement the macOS one), so every such run is
 * unsandboxed by construction. A command may also write outside the Downloads folder. Both are asked
 * once per program / per folder when the user checks "always"; nothing else is remembered. Options that
 * run other programs or load code are refused, not offered as a grant.
 *
 * A folder grant that would cover the home folder or a drive root is never rememberable: a yes there is
 * a yes to everything the user owns.
 */

import { homedir } from 'node:os'
import { dirname, isAbsolute, parse, relative, resolve } from 'node:path'
import { readJsonFile, writeJsonFileAtomic } from './store-file'
import type { MediaGrants, MediaRisk } from '../shared/media'

const sameCase = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path)

/** Whether `path` is `folder` or inside it. */
export const inside = (folder: string, path: string): boolean => {
  const rel = relative(sameCase(resolve(folder)), sameCase(resolve(path)))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** The folder an 'outside' reason writes in: the one it names, else its file's folder. */
export const folderOf = (risk: MediaRisk): string => risk.folder ?? dirname(risk.detail)

/** A folder too wide to allow for good: a drive root, the home folder, or a parent of it. */
export const tooWide = (folder: string, home = homedir()): boolean => {
  const target = resolve(folder)
  return target === parse(target).root || inside(target, home)
}

/** Whether checking "always" can cover this reason. */
export const rememberableRisk = (risk: MediaRisk, home = homedir()): boolean => {
  if (risk.kind === 'unsandboxed') return true
  if (!isAbsolute(folderOf(risk))) return false
  return !tooWide(folderOf(risk), home)
}

/** Whether an existing grant already covers this reason. */
export const coveredRisk = (risk: MediaRisk, grants: MediaGrants): boolean => {
  if (risk.kind === 'unsandboxed') return grants.programs.includes(risk.detail)
  return grants.folders.some((folder) => inside(folder, risk.detail))
}

export const coversAll = (risks: readonly MediaRisk[], grants: MediaGrants): boolean =>
  risks.length > 0 && risks.every((risk) => coveredRisk(risk, grants))

/** The grants extended with these reasons: each program once, one folder per subtree. */
export const withGrants = (grants: MediaGrants, risks: readonly MediaRisk[]): MediaGrants => {
  const programs = [...grants.programs]
  let folders = [...grants.folders]
  for (const risk of risks) {
    if (risk.kind === 'unsandboxed' && !programs.includes(risk.detail)) programs.push(risk.detail)
    if (risk.kind === 'outside') {
      const folder = resolve(folderOf(risk))
      if (folders.some((existing) => inside(existing, folder))) continue
      // A wider grant takes the place of the narrower ones inside it.
      folders = [...folders.filter((existing) => !inside(folder, existing)), folder]
    }
  }
  return { programs, folders }
}

/** What survives a hand-edited or half-written file: strings that name something. */
const sanitizeGrants = (raw: unknown): MediaGrants => {
  if (typeof raw !== 'object' || raw === null) throw new Error('the media grants file is not an object')
  const record = raw as Record<string, unknown>
  const strings = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
      : []
  return { programs: strings(record['programs']), folders: strings(record['folders']) }
}

/**
 * The remembered grants, optionally persisted.
 *
 * Constructed without a file in tests, where the same in-memory behaviour is what the rules need. A
 * corrupt file falls back to no grants: that asks again, which is the safe direction for a permission.
 */
export class MediaGrantStore {
  private grants: MediaGrants
  private readonly file: string | null

  constructor(file: string | null = null) {
    this.file = file
    const loaded =
      file === null
        ? { programs: [], folders: [] }
        : readJsonFile<MediaGrants>(file, sanitizeGrants, { programs: [], folders: [] }).value
    this.grants = { programs: [...loaded.programs], folders: [...loaded.folders] }
  }

  get(): MediaGrants {
    return { programs: [...this.grants.programs], folders: [...this.grants.folders] }
  }

  covers(risks: readonly MediaRisk[]): boolean {
    return coversAll(risks, this.grants)
  }

  remember(risks: readonly MediaRisk[]): void {
    this.grants = withGrants(this.grants, risks)
    if (this.file !== null) writeJsonFileAtomic(this.file, this.grants)
  }

  forgetProgram(program: string): void {
    this.grants = { ...this.grants, programs: this.grants.programs.filter((entry) => entry !== program) }
    if (this.file !== null) writeJsonFileAtomic(this.file, this.grants)
  }

  forgetFolder(folder: string): void {
    this.grants = { ...this.grants, folders: this.grants.folders.filter((entry) => entry !== folder) }
    if (this.file !== null) writeJsonFileAtomic(this.file, this.grants)
  }
}

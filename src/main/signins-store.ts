/**
 * The sign-ins file: one row per site, plus the sites removed by hand.
 *
 * The read path rebuilds every row field by field instead of trusting it. That is not defensiveness
 * for its own sake: this file is written by a browser that holds bearer tokens, and a row that
 * carried a cookie's value would be a login written to disk. The only cookie fields in the schema are
 * name, domain and end, so a hand-edited or older file cannot smuggle a value through.
 */
import { readJsonFile, writeJsonFileAtomic } from './store-file'
import type { SignInCookie, SignInSite, SignInsFile } from '../shared/signins'

const MAX_SITES = 2000
const MAX_IGNORED = 500

const readCookie = (raw: unknown): SignInCookie | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const source = raw as Record<string, unknown>
  const name = typeof source.name === 'string' ? source.name.trim() : ''
  if (name === '') return null
  const domain = typeof source.domain === 'string' ? source.domain : ''
  const expiresAt =
    typeof source.expiresAt === 'number' && Number.isFinite(source.expiresAt) ? source.expiresAt : null
  return { name, domain, expiresAt }
}

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const readSite = (raw: unknown): SignInSite | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const source = raw as Record<string, unknown>
  const site = typeof source.site === 'string' ? source.site.trim().toLowerCase() : ''
  if (site === '') return null
  const addedAt = finite(source.addedAt) ?? Date.now()
  const auth = Array.isArray(source.auth)
    ? source.auth.map(readCookie).filter((cookie): cookie is SignInCookie => cookie !== null)
    : []
  const identity = Array.isArray(source.identity)
    ? source.identity.filter((token): token is string => typeof token === 'string').slice(0, 60)
    : []
  const heldIn = source.heldIn === 'cookies' || source.heldIn === 'page' ? source.heldIn : null
  return {
    site,
    url: typeof source.url === 'string' ? source.url : `https://${site}/`,
    title: typeof source.title === 'string' ? source.title : site,
    addedAt,
    since: finite(source.since) ?? addedAt,
    auth,
    identity,
    who: typeof source.who === 'string' ? source.who : null,
    heldIn,
    keepAlive: source.keepAlive !== false,
    lastVisitAt: finite(source.lastVisitAt),
    lastRenewedAt: finite(source.lastRenewedAt),
    lastCheckedAt: finite(source.lastCheckedAt),
    testUrl: typeof source.testUrl === 'string' ? source.testUrl : null,
    seenAt: finite(source.seenAt),
    missed: Math.max(0, Math.min(2, Math.round(finite(source.missed) ?? 0))),
    slides: typeof source.slides === 'boolean' ? source.slides : null
  }
}

export const readSignIns = (raw: unknown): SignInsFile => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { sites: [], ignored: [] }
  const source = raw as Record<string, unknown>
  const sites: SignInSite[] = []
  if (Array.isArray(source.sites)) {
    for (const candidate of source.sites) {
      const site = readSite(candidate)
      if (site === null || sites.some((existing) => existing.site === site.site)) continue
      sites.push(site)
      if (sites.length >= MAX_SITES) break
    }
  }
  const ignored = Array.isArray(source.ignored)
    ? source.ignored
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry, index, all) => entry !== '' && all.indexOf(entry) === index)
        .slice(0, MAX_IGNORED)
    : []
  return { sites, ignored }
}

export class SignInsStore {
  private data: SignInsFile

  constructor(private readonly file: string) {
    const read = readJsonFile<SignInsFile>(file, (raw) => readSignIns(raw ?? {}), { sites: [], ignored: [] })
    this.data = read.value
  }

  get(): SignInsFile {
    return {
      sites: this.data.sites.map((site) => ({ ...site, auth: site.auth.map((cookie) => ({ ...cookie })), identity: [...site.identity] })),
      ignored: [...this.data.ignored]
    }
  }

  set(next: SignInsFile): SignInsFile {
    this.data = readSignIns(next)
    writeJsonFileAtomic(this.file, this.data)
    return this.get()
  }

  update(patch: Partial<SignInsFile>): SignInsFile {
    return this.set({ ...this.data, ...patch })
  }
}

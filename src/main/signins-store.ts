/**
 * The sign-in list on disk.
 *
 * One JSON file beside the other stores, read through `readJsonFile` so a bad file is kept as a copy
 * rather than overwritten, and sanitised through `sanitizeSignInFile` so a value somebody pasted into
 * it cannot survive a read. The file is the only durable place this feature touches, which is why it
 * is a tiny module with no Electron import: its correctness is testable with a temp directory.
 */
import { readJsonFile, writeJsonFileAtomic } from './store-file'
import { sanitizeSignInFile, type SignInFile, type SignInSite } from '../shared/signins'

const EMPTY: SignInFile = { sites: [], ignored: [] }

export class SignInsStore {
  private data: SignInFile

  constructor(private readonly file: string) {
    this.data = this.read()
  }

  private read(): SignInFile {
    const read = readJsonFile<SignInFile>(this.file, (raw) => sanitizeSignInFile(raw ?? {}), { ...EMPTY })
    if (read.ok === 'recovered') console.warn(`[signins] kept the unreadable file as ${read.backup ?? read.file}`)
    return read.value
  }

  get(): SignInFile {
    return {
      sites: this.data.sites.map((site) => ({ ...site, identity: [...site.identity], auth: site.auth.map((cookie) => ({ ...cookie })) })),
      ignored: [...this.data.ignored]
    }
  }

  set(next: SignInFile): SignInFile {
    this.data = sanitizeSignInFile(next)
    writeJsonFileAtomic(this.file, this.data)
    return this.get()
  }

  update(patch: SignInFile | ((current: SignInFile) => SignInFile | SignInSite[])): SignInFile {
    const current = this.get()
    const next = typeof patch === 'function' ? patch(current) : patch
    return this.set(Array.isArray(next) ? { ...current, sites: next } : next)
  }
}

/**
 * Where the web_search provider and its keys live.
 *
 * Its own file (`search.json`, 0600) rather than `settings.json`: a key is a secret with a lifetime of
 * its own, and the settings layer returns its whole object to the renderer (`publicPath`). Keeping the
 * key here means no renderer read can ever carry it, not even by accident.
 *
 * The file is read on every answer instead of cached at construction: the agent process asks for its
 * config when settings change, and a person may edit the file between those moments.
 */
import { writeJsonFileAtomic, readJsonFile, type StoreFileOps } from './store-file'
import {
  sanitizeSearchFile,
  searchConfigOf,
  searchStateOf,
  type SearchConfig,
  type SearchFile,
  type SearchProviderId,
  type SearchState
} from '../shared/search'

const PRIVATE_FILE_MODE = 0o600

export class SearchStore {
  private readonly ops: Partial<StoreFileOps> | undefined

  constructor(private readonly file: string, ops?: Partial<StoreFileOps>) {
    this.ops = ops
  }

  private read(): SearchFile {
    const read = readJsonFile<SearchFile>(this.file, sanitizeSearchFile, {}, { ops: this.fileOps() })
    return read.value
  }

  private write(file: SearchFile): void {
    writeJsonFileAtomic(this.file, sanitizeSearchFile(file), { ops: this.fileOps() })
  }

  /** 0600 is fixed rather than inherited: this file holds service keys. */
  private fileOps(): Partial<StoreFileOps> {
    return { ...this.ops, mode: () => PRIVATE_FILE_MODE }
  }

  state(): SearchState {
    return searchStateOf(this.read())
  }

  /** What the agent process receives. Null when the chosen service has no key, which removes the tool. */
  config(): SearchConfig | null {
    return searchConfigOf(this.read())
  }

  setProvider(provider: SearchProviderId): SearchState {
    const file = this.read()
    this.write({ ...file, provider })
    return this.state()
  }

  /**
   * Store a key for one service and select it.
   *
   * The key is not tested with a live search here: a settings save that blocks on somebody else's
   * network is a save that can fail for reasons the user cannot act on. The tool reports the
   * provider's own error on the first real search instead.
   */
  connect(provider: SearchProviderId, apiKey: string): SearchState {
    const key = apiKey.trim()
    if (key === '') throw new Error('Enter a key first.')
    const file = this.read()
    this.write({ ...file, provider, keys: { ...file.keys, [provider]: key } })
    return this.state()
  }

  disconnect(provider: SearchProviderId): SearchState {
    const file = this.read()
    const keys = { ...file.keys }
    delete keys[provider]
    // `keys` is written unconditionally: spreading the old file and only adding `keys` when it is
    // non-empty left the deleted key in the spread, so the next read found it again.
    this.write({ ...file, keys })
    return this.state()
  }
}

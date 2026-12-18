/**
 * The proxy an extension has requested, remembered across restarts.
 *
 * Chrome lets one extension take charge of a profile's proxy with `chrome.proxy.settings`. Electron has
 * no such API, so Aster keeps each extension's choice in `extension-proxy.json` and applies the last
 * choice of a currently loaded extension to the browser's network. When no extension is in charge the
 * user's own Settings proxy is the baseline.
 */
import { readJsonFile, writeJsonFileAtomic } from '../store-file'
import { sanitizeProxy, toElectronProxy, type ElectronProxyConfig, type ProxySettings } from '../proxy'
import { proxyConfigOf } from './chrome-proxy'

export type ProxyScope = 'regular' | 'regular_only'
export type LevelOfControl =
  | 'not_controllable'
  | 'controlled_by_other_extensions'
  | 'controllable_by_this_extension'
  | 'controlled_by_this_extension'

export interface ProxyEntry {
  readonly extensionId: string
  readonly settings: ProxySettings
  readonly regularOnly: boolean
  /** Monotonic order: the last loaded extension to set a proxy is the one in charge. */
  readonly order: number
}

export interface ProxyStore {
  get(): { entries: ProxyEntry[] }
  set(value: { entries: ProxyEntry[] }): void
}

export function createFileProxyStore(file: string): ProxyStore {
  let state: { entries: ProxyEntry[] } | null = null
  const read = (): { entries: ProxyEntry[] } => {
    if (state !== null) return state
    const value = readJsonFile<{ entries: ProxyEntry[] }>(file, (raw) => {
      if (raw === null || typeof raw !== 'object') return { entries: [] }
      const rows = (raw as { entries?: unknown }).entries
      return { entries: Array.isArray(rows) ? (rows as ProxyEntry[]) : [] }
    }, { entries: [] })
    state = value.value
    return state
  }
  return {
    get: () => {
      // Ignore malformed/hand-edited rows rather than letting one bad entry break startup.
      const entries = read().entries.filter(
        (entry): entry is ProxyEntry =>
          entry !== null &&
          typeof entry === 'object' &&
          typeof entry.extensionId === 'string' &&
          typeof entry.order === 'number' &&
          Number.isFinite(entry.order)
      ).map((entry) => ({
        extensionId: entry.extensionId,
        settings: sanitizeProxy(entry.settings),
        regularOnly: entry.regularOnly === true,
        order: entry.order
      }))
      return { entries }
    },
    set: (value) => {
      writeJsonFileAtomic(file, value)
      state = { entries: value.entries.map((entry) => ({ ...entry, settings: { ...entry.settings } })) }
    }
  }
}

export interface ExtensionProxyOptions {
  readonly store: ProxyStore
  /** Whether an extension is loaded now. */
  readonly isLoaded: (extensionId: string) => boolean
  /** Applies one Electron proxy config to regular targets or private-only targets. */
  readonly apply: (config: ElectronProxyConfig, privateOnly: boolean) => void
  /** The user's own Settings proxy, used when no loaded extension is in charge. */
  readonly baselineSettings: () => ProxySettings
}

export class ExtensionProxy {
  private baseline: ElectronProxyConfig = { mode: 'system' }
  private readonly suspended = new Set<string>()
  private readonly changeListeners = new Set<(controller: string | null) => void>()

  constructor(private readonly options: ExtensionProxyOptions) {
    this.baseline = toElectronProxy(options.baselineSettings())
  }

  /** Settings › Proxy changed; this is what applies while no extension is in charge. */
  setBaseline(config: ElectronProxyConfig): void {
    this.baseline = config
    this.apply()
  }

  onChange(listener: (controller: string | null) => void): void {
    this.changeListeners.add(listener)
  }

  controllerId(): string | null {
    return this.controller(false)?.extensionId ?? null
  }

  get(extensionId: string): { value: Record<string, unknown>; levelOfControl: LevelOfControl } {
    const controller = this.controller(false)
    return {
      value: proxyConfigOf(controller?.settings ?? this.options.baselineSettings()),
      levelOfControl: this.levelOfControl(extensionId)
    }
  }

  levelOfControl(extensionId: string): LevelOfControl {
    const controller = this.controller(false)
    if (controller === null) return 'controllable_by_this_extension'
    return controller.extensionId === extensionId ? 'controlled_by_this_extension' : 'controlled_by_other_extensions'
  }

  set(extensionId: string, settings: ProxySettings, scope: ProxyScope = 'regular'): void {
    this.checkScope(scope)
    this.suspended.delete(extensionId)
    const clean = sanitizeProxy(settings)
    const entries = this.options.store.get().entries
    const order = entries.reduce((max, entry) => Math.max(max, entry.order), 0) + 1
    const next: ProxyEntry = { extensionId, settings: clean, regularOnly: scope === 'regular_only', order }
    this.options.store.set({
      entries: [...entries.filter((entry) => entry.extensionId !== extensionId), next]
    })
    this.apply()
  }

  clear(extensionId: string, scope: ProxyScope = 'regular'): void {
    this.checkScope(scope)
    this.forget(extensionId)
  }

  forget(extensionId: string): void {
    this.suspended.delete(extensionId)
    const entries = this.options.store.get().entries
    if (!entries.some((entry) => entry.extensionId === extensionId)) return
    this.options.store.set({ entries: entries.filter((entry) => entry.extensionId !== extensionId) })
    this.apply()
  }

  prune(installed: ReadonlySet<string>): void {
    for (const id of [...this.suspended]) if (!installed.has(id)) this.suspended.delete(id)
    const entries = this.options.store.get().entries
    const kept = entries.filter((entry) => installed.has(entry.extensionId))
    if (kept.length === entries.length) return
    this.options.store.set({ entries: kept })
    this.apply()
  }

  /**
   * Electron emits extension-unloaded while getExtension(id) still returns the extension. Hide its
   * saved choice now, without erasing it, so a later enable can restore the preference.
   */
  unloaded(extensionId: string): void {
    this.suspended.add(extensionId)
    this.apply()
  }

  /** An extension was loaded: let its saved choice take part in controller selection again. */
  loaded(extensionId: string): void {
    this.suspended.delete(extensionId)
    this.apply()
    if (!this.options.isLoaded(extensionId)) queueMicrotask(() => this.apply())
  }

  /** Re-evaluate after extension load/unload events (called by setup). */
  sync(): void {
    this.apply()
  }

  private checkScope(scope: string): asserts scope is ProxyScope {
    if (scope === 'regular' || scope === 'regular_only') return
    if (scope === 'incognito_persistent' || scope === 'incognito_session_only') {
      throw new Error('You do not have permission to access incognito preferences.')
    }
    throw new Error(`Invalid scope "${scope}".`)
  }

  /** The effective config for regular or private-window sessions (regular_only is skipped privately). */
  configFor(forPrivate: boolean): ElectronProxyConfig {
    const entry = this.controller(forPrivate)
    return entry === null ? this.baseline : toElectronProxy(entry.settings)
  }

  private orderedEntries(): ProxyEntry[] {
    return [...this.options.store.get().entries].sort((a, b) => a.order - b.order)
  }

  private controller(forPrivate: boolean): ProxyEntry | null {
    const entries = this.orderedEntries()
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]!
      if (forPrivate && entry.regularOnly) continue
      if (this.suspended.has(entry.extensionId)) continue
      if (this.options.isLoaded(entry.extensionId)) return entry
    }
    return null
  }

  private apply(): void {
    this.options.apply(this.configFor(false), false)
    this.options.apply(this.configFor(true), true)
    const controller = this.controllerId()
    for (const listener of this.changeListeners) listener(controller)
  }
}

/** `chrome.proxy` scopes accepted by this browser; private windows have no extensions. */
export const proxyScopeOf = (raw: unknown): ProxyScope | null =>
  raw === undefined || raw === 'regular'
    ? 'regular'
    : raw === 'regular_only'
      ? 'regular_only'
      : null

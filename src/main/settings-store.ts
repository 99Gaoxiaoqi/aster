
import { readJsonFile, writeJsonFileAtomic } from './store-file'
import { parseLayout } from './session-partition'
import type { StoreFileOps } from './store-file'
import { join } from 'node:path'
import type { AppearanceSettings, BehaviourSettings, ProviderConfig, ProxySettings, Settings } from '../shared/types'
import { PROXY_DEFAULTS, sanitizeProxy } from './proxy'

/**
 * The values the settings surface owns. The *shape* is Cindy's (`shared/types.ts`), because the
 * renderer reads it too; the *defaults* and the validation are here, because this is the file that
 * decides what a stored value means. Nothing else in `src/` should carry a second copy of either.
 */
export const APPEARANCE_DEFAULTS: AppearanceSettings = {
  // Light, not `system`, and that is a decision rather than an oversight: a first launch should look like the
  // screenshots and like the thing that was reviewed. The owner asked for it explicitly; `system` stays
  // available as a choice in the settings surface.
  theme: 'light',
  fontScale: 1,
  newTabUrl: 'aster://newtab',
  homepageUrl: '',
  agentPanelOpen: true
}

/** The range the settings surface is allowed to offer, in one place so the UI and the store agree. */
export const FONT_SCALE_MIN = 0.8
export const FONT_SCALE_MAX = 1.4

const THEMES: readonly AppearanceSettings['theme'][] = ['light', 'dark', 'system']

/** A stored value is kept only when it is one this app understands; anything else is the default. */
const pickTheme = (value: unknown): AppearanceSettings['theme'] =>
  typeof value === 'string' && (THEMES as readonly string[]).includes(value)
    ? (value as AppearanceSettings['theme'])
    : APPEARANCE_DEFAULTS.theme

const pickScale = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return APPEARANCE_DEFAULTS.fontScale
  // Clamped, not rejected: a file that says 2 is a typo with an obvious intent, and refusing it
  // would snap the whole surface back to default. The floor wins when both ends are crossed.
  return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, value))
}

const asAddress = (value: unknown, fallback: string): string => {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  // A stored address is used as a URL: refuse anything with a control character, and keep it short
  // enough that it cannot become a novel. This is validation, not sanitising - the browser still
  // decides what a string means when it navigates.
  if (/[\u0000-\u001f]/.test(trimmed)) return fallback
  return trimmed.length > 2048 ? fallback : trimmed
}

/**
 * Every field is validated on the way in, so a hand-edited or half-written settings file degrades to
 * a default per key instead of replacing the whole object - one bad value on disk must not silently
 * reset theme, scale and both addresses.
 */
export const sanitizeAppearance = (raw: unknown): AppearanceSettings => {
  const source = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  return {
    theme: pickTheme(source.theme),
    fontScale: pickScale(source.fontScale),
    newTabUrl: asAddress(source.newTabUrl, APPEARANCE_DEFAULTS.newTabUrl),
    homepageUrl: asAddress(source.homepageUrl, APPEARANCE_DEFAULTS.homepageUrl),
    agentPanelOpen:
      typeof source.agentPanelOpen === 'boolean' ? source.agentPanelOpen : APPEARANCE_DEFAULTS.agentPanelOpen
  }
}

/**
 * What the browser does, as opposed to how it looks.
 *
 * The tidying rules default to off: they rewrite something the user did not type (a title from a
 * site, a filename from a server), and changing that without being asked is the kind of help
 * people resent. The route table starts empty, which is also what makes "no rules, no change"
 * true rather than promised.
 */
export const BEHAVIOUR_DEFAULTS: BehaviourSettings = {
  // `shared` is today's behaviour: pages live in the default session. `split` puts them in their own
  // persisted partition, which the scheme in `docs/session-partition-plan.md` describes - and which nobody
  // should get without choosing it, because migrating a shared session logs sites out (localStorage and
  // IndexedDB do not move with the cookies).
  sessionLayout: 'shared',
  tidyTabTitles: false,
  tidyDownloadNames: false,
  cleanAfterMinutes: 0,
  routes: []
}

const DEFAULTS: Settings = {
  provider: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4.1-mini',
    protocol: 'openai-chat'
  },
  language: 'system',
  restoreSession: true,
  firstRunDone: false,
  agentTabLimit: 20,
  appearance: APPEARANCE_DEFAULTS,
  behaviour: BEHAVIOUR_DEFAULTS,
  proxy: PROXY_DEFAULTS
}

/**
 * `electron` is required lazily: the store is a plain JSON file, and importing it from a test should
 * not drag in an Electron runtime that only exists inside the packaged app. Callers that want the
 * default location get it from `app.getPath`; callers that pass a path never touch Electron at all.
 */
const defaultFile = (): string => {
  const electron = require('electron') as typeof import('electron')
  return join(electron.app.getPath('userData'), 'settings.json')
}

/** Tiny atomic-enough JSON store for local settings. */
/**
 * 0600, and passed in rather than inherited.
 *
 * The file layer keeps an existing file's mode and uses the system default when there is none - correct for
 * a bookmark list, wrong for a file holding a provider key: a first launch would create it readable by every
 * account on the machine. This is not a preference, so it is not left to the default.
 */
const PRIVATE_FILE_MODE = 0o600

export class SettingsStore {
  /** Where an unreadable settings file was moved, so a caller can say so instead of showing defaults. */
  private corruptCopy: string | null = null

  corruptFile(): string | null {
    return this.corruptCopy
  }

  private data: Settings
  private readonly file: string
  /**
   * Injected file operations, so the mode this class passes can be **observed** instead of inferred.
   *
   * Permission bits are a system call, not a return value: on Windows `stat().mode` reports roughly 0666
   * whatever was asked for, so an assertion about the mode on disk is either red on this platform forever or
   * a green ornament. An injected recorder sees the value that was actually requested, on every platform.
   */
  private readonly ops: Partial<StoreFileOps> | undefined

  constructor(file: string = defaultFile(), ops?: Partial<StoreFileOps>) {
    this.file = file
    this.ops = ops
    this.data = this.load()
  }

  /** The mode is fixed, not inherited, and this is the one place that decides it. */
  private fileOps(): Partial<StoreFileOps> {
    return { ...this.ops, mode: () => PRIVATE_FILE_MODE }
  }

  /**
   * The same rule as the bookmark store, and it matters more here: this file holds the provider key, so the
   * copy that must not be overwritten is the only copy of a secret the user may have to retype.
   */
  private load(): Settings {
    // A rejected shape is treated as a corrupt file, not as a partial read: a settings file that merges
    // half of what it found would hide the loss inside a plausible-looking result.
    const read = readJsonFile<Settings>(this.file, (raw) => {
      const parsed = (raw ?? {}) as Partial<Settings>
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('settings root is not an object')
      return {
        ...structuredClone(DEFAULTS),
        ...parsed,
        // An existing file without this key was written before the wizard existed. Reading that as "not
        // answered" would put a first-run dialog in front of every upgrade.
        firstRunDone: typeof parsed.firstRunDone === 'boolean' ? parsed.firstRunDone : true,
        language: parsed.language === 'zh-CN' || parsed.language === 'en' ? parsed.language : DEFAULTS.language,
        provider: { ...DEFAULTS.provider, ...(parsed.provider ?? {}), protocol: parsed.provider?.protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-chat' },
        appearance: sanitizeAppearance(parsed.appearance)
      }
    }, structuredClone(DEFAULTS), { ops: this.fileOps() })
    if (read.ok === 'recovered') this.corruptCopy = read.backup ?? read.file
    return read.value
  }

  get(): Settings {
    return structuredClone(this.data)
  }

  getAppearance(): AppearanceSettings {
    return structuredClone(this.data.appearance)
  }

  /**
   * Applies a partial patch and returns what is now stored, so the caller can render the values the
   * store actually accepted instead of the ones it hoped for. An unknown key is ignored rather than
   * written: a typo in a renderer must not end up persisted.
   */
  setAppearance(patch: Partial<AppearanceSettings>): AppearanceSettings {
    this.data = { ...this.data, appearance: sanitizeAppearance({ ...this.data.appearance, ...patch }) }
    this.write()
    return this.getAppearance()
  }

  /** The behaviour settings, read as a copy for the same reason the appearance ones are. */
  /** How the network is reached, validated on the way in so a stored value is always applicable. */
  getProxy(): ProxySettings {
    return { ...this.data.proxy }
  }

  setProxy(patch: ProxySettings): ProxySettings {
    this.data = { ...this.data, proxy: sanitizeProxy({ ...this.data.proxy, ...patch }) }
    this.write()
    return this.getProxy()
  }

  getBehaviour(): BehaviourSettings {
    const source = this.data.behaviour
    return { ...source, routes: source.routes.map((rule) => ({ ...rule })) }
  }

  /**
   * Merge a behaviour patch and persist. Only values this app understands are kept: a caller that
   * writes an unknown shape must not be able to poison the file the next read depends on.
   */
  setBehaviour(patch: Partial<BehaviourSettings>): BehaviourSettings {
    const current = this.data.behaviour
    const next: BehaviourSettings = {
      // Read through the same parser the file uses: a caller passing 'SPLIT' should get the stored value,
      // not a value the next read would reject.
      sessionLayout:
        patch.sessionLayout === undefined ? current.sessionLayout : parseLayout(patch.sessionLayout),
      tidyTabTitles: typeof patch.tidyTabTitles === 'boolean' ? patch.tidyTabTitles : current.tidyTabTitles,
      tidyDownloadNames:
        typeof patch.tidyDownloadNames === 'boolean' ? patch.tidyDownloadNames : current.tidyDownloadNames,
      cleanAfterMinutes:
        typeof patch.cleanAfterMinutes === 'number' && Number.isFinite(patch.cleanAfterMinutes)
          ? Math.max(0, Math.min(1440, Math.round(patch.cleanAfterMinutes)))
          : current.cleanAfterMinutes,
      routes: Array.isArray(patch.routes) ? patch.routes.slice(0, 50) : current.routes
    }
    this.data = { ...this.data, behaviour: next }
    this.write()
    return this.getBehaviour()
  }

  setProvider(provider: ProviderConfig): void {
    const apiKey = provider.apiKey.trim() || this.data.provider.apiKey
    const protocol = provider.protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-chat'
    this.data = { ...this.data, provider: { ...provider, apiKey, protocol } }
    this.write()
  }

  /**
   * `appearance` is excluded on purpose: it has its own setter, which validates every field. Allowing it
   * through here would be a second door into the same values, and that door does not sanitise - a caller
   * could persist a theme the stylesheet cannot render.
   */
  patch(patch: Partial<Omit<Settings, 'provider' | 'appearance'>>): void {
    this.data = { ...this.data, ...patch }
    this.write()
  }

  isConfigured(): boolean {
    return Boolean(this.data.provider.baseUrl && this.data.provider.model && this.data.provider.apiKey)
  }

  /**
   * Records that the first run has been answered, whatever the answer was.
   *
   * Its own method rather than a settings patch: `setAppearance` takes appearance keys, and "we have asked you
   * once" is not one of those. A wizard that wrote itself into the appearance block would be the first place
   * somebody looks for a theme bug.
   */
  /**
   * The UI language, or `system` when nobody has chosen.
   *
   * Top-level rather than under `behaviour` because it is not one switch among many: it is the language of
   * the whole surface, and a value that cannot be read is not a preference - it is a broken install, so an
   * unrecognised value falls back to `system` the same way a missing one does.
   */
  getLanguage(): string {
    return this.data.language
  }

  setLanguage(language: string): string {
    const next = language === 'zh-CN' || language === 'en' ? language : 'system'
    this.data = { ...this.data, language: next }
    this.write()
    return next
  }

  markFirstRunDone(): boolean {
    this.data = { ...this.data, firstRunDone: true }
    this.write()
    return this.data.firstRunDone
  }

  publicPath() {
    const { apiKey, ...rest } = this.data.provider
    return {
      ...this.data,
      provider: { ...rest, hasKey: Boolean(apiKey) }
    }
  }

  private write(): void {
    // Mode is inherited from the existing file by the write layer, so this stays 0600 instead of becoming
    // readable to every account on the machine.
    writeJsonFileAtomic(this.file, this.data, { ops: this.fileOps() })
  }
}

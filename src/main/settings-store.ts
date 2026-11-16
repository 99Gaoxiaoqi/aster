import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppearanceSettings, BehaviourSettings, ProviderConfig, ProxySettings, Settings } from '../shared/types'
import { PROXY_DEFAULTS, sanitizeProxy } from './proxy'

/**
 * The values the settings surface owns. The *shape* is Cindy's (`shared/types.ts`), because the
 * renderer reads it too; the *defaults* and the validation are here, because this is the file that
 * decides what a stored value means. Nothing else in `src/` should carry a second copy of either.
 */
export const APPEARANCE_DEFAULTS: AppearanceSettings = {
  theme: 'system',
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
  restoreSession: true,
  agentTabLimit: 12,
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
export class SettingsStore {
  private data: Settings
  private readonly file: string

  constructor(file: string = defaultFile()) {
    this.file = file
    this.data = this.load()
  }

  private load(): Settings {
    try {
      if (!existsSync(this.file)) return structuredClone(DEFAULTS)
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Settings>
      return {
        ...structuredClone(DEFAULTS),
        ...parsed,
        provider: { ...DEFAULTS.provider, ...(parsed.provider ?? {}), protocol: parsed.provider?.protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-chat' },
        appearance: sanitizeAppearance(parsed.appearance)
      }
    } catch {
      return structuredClone(DEFAULTS)
    }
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

  publicPath() {
    const { apiKey, ...rest } = this.data.provider
    return {
      ...this.data,
      provider: { ...rest, hasKey: Boolean(apiKey) }
    }
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 })
    try {
      // Windows allows overwrite through renameSync's implementation; this keeps a torn
      // settings file from replacing a good one.
      renameSync(temp, this.file)
    } catch (error) {
      unlinkSync(temp)
      throw error
    }
  }
}

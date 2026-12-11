
import { readJsonFile, writeJsonFileAtomic } from './store-file'
import { readSettings } from './settings-schema'
import { describeReport } from './store-schema'
import { parseLayout } from './session-partition'
import type { StoreFileOps } from './store-file'
import { join } from 'node:path'
import type {
  AgentModelsSettings,
  AppearanceSettings,
  BehaviourSettings,
  EngineModelMap,
  ProviderConfig,
  ProxySettings,
  Settings
} from '../shared/types'
import { PROXY_DEFAULTS, sanitizeProxy } from './proxy'
import { DEFAULT_AGENT_MODELS, sanitizeAgentModels } from './agent-models'
import { DEFAULT_ENGINE_MODELS, NO_DEFAULT_ENGINE, sanitizeDefaultEngine, withEngineModel } from './engine-models'
import { normalizeSiteInput } from './activity-filter'
import { normalizeSiteList } from './page-translate-model'
import { parseNewWindowTarget } from '../shared/window-model'
import { DEFAULT_PROVIDER_BASE_URL, normalizeProviderBaseUrl } from '../shared/provider-endpoint'
import { providerConfigured } from '../shared/provider-readiness'
import { DEFAULT_REMOTE_AUTO_OFF } from '../shared/remote'
import { sanitizeTranslateSettings } from '../shared/inpage-translate'

// Re-exported so every existing importer keeps its path; the definitions moved to break a cycle with
// settings-schema.ts, which reads the same defaults.
export { APPEARANCE_DEFAULTS, BEHAVIOUR_DEFAULTS, FONT_SCALE_MAX, FONT_SCALE_MIN, sanitizeAppearance } from './settings-rules'
import { APPEARANCE_DEFAULTS, BEHAVIOUR_DEFAULTS, sanitizeAppearance } from './settings-rules'
const DEFAULTS: Settings = {
  provider: {
    baseUrl: DEFAULT_PROVIDER_BASE_URL,
    apiKey: '',
    model: 'gpt-4.1-mini',
    protocol: 'openai-chat',
    // Text-only until the user says otherwise: the failure of guessing "yes" is a 400 on the first
    // screenshot, while guessing "no" only costs a switch in Settings.
    supportsImages: false
  },
  language: 'system',
  restoreSession: true,
  firstRunDone: false,
  agentTabLimit: 20,
  appearance: APPEARANCE_DEFAULTS,
  behaviour: BEHAVIOUR_DEFAULTS,
  proxy: PROXY_DEFAULTS,
  agentModels: DEFAULT_AGENT_MODELS,
  engineModels: DEFAULT_ENGINE_MODELS,
  defaultEngine: NO_DEFAULT_ENGINE,
  siteLearning: true,
  skillsMarketUrl: '',
  hiddenSelectionSites: [],
  translateAutoSites: [],
  translateNeverSites: [],
  activityExcludedSites: [],
  remoteAccess: false,
  remoteProfileId: '',
  remoteOwnProfileId: '',
  remoteTunnel: 'quick',
  remoteHostname: '',
  remoteAutoOffHours: DEFAULT_REMOTE_AUTO_OFF,
  translate: { display: 'bilingual', always: [], never: [] }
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
    // A file that is not an object at all is still treated as corrupt rather than patched into something
    // plausible; a file that is an object goes through the schema, which repairs per field and says what it
    // repaired. "Missing" and "damaged" are different answers, and only one of them is a bug in us.
    const read = readJsonFile<Settings>(this.file, (raw) => {
      // The schema decides what a settings file may contain. Spreading what we found would keep every key
      // this version does not know, which is how a value from an older build survives a rewrite and then
      // looks like a setting nobody can find in the UI.
      const parsed = readSettings(raw ?? {})
      // A repair that happens quietly is a repair nobody can audit: say what was dropped, once per load.
      const line = describeReport(this.file, parsed.report)
      if (line !== '') console.warn('[settings] ' + line)
      return parsed.value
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

  /** Which engine/model does work that is not the visible conversation; empty means follow it. */
  getAgentModels(): AgentModelsSettings {
    return structuredClone(this.data.agentModels)
  }

  setAgentModels(patch: Partial<AgentModelsSettings>): AgentModelsSettings {
    this.data = { ...this.data, agentModels: sanitizeAgentModels({ ...this.data.agentModels, ...patch }) }
    this.write()
    return this.getAgentModels()
  }

  /** The model each engine was last used with; the composer menu's last-used tag is its only reader. */
  getEngineModels(): EngineModelMap {
    return { ...this.data.engineModels }
  }

  /** The engine new conversations start on; `''` means nobody has chosen one. */
  getDefaultEngine(): string {
    return this.data.defaultEngine
  }

  /**
   * Records what one successful switch landed on.
   *
   * Both fields are written in one call and therefore one disk write: they are one click's answer, and
   * a reader that saw the new default beside the old last-used model would be looking at two moments.
   */
  rememberEngine(engineId: string, model: string): { defaultEngine: string; engineModels: EngineModelMap } {
    // A half answer is not a choice: an engine with no model cannot be what new chats start on, so this
    // keeps the file as it was rather than recording a default the composer could never have produced.
    if (engineId.trim() === '' || model.trim() === '') {
      return { defaultEngine: this.getDefaultEngine(), engineModels: this.getEngineModels() }
    }
    this.data = {
      ...this.data,
      defaultEngine: sanitizeDefaultEngine(engineId),
      engineModels: withEngineModel(this.data.engineModels, engineId, model)
    }
    this.write()
    return { defaultEngine: this.getDefaultEngine(), engineModels: this.getEngineModels() }
  }

  /** Whether a finished run teaches the notes its sites' skills carry. */
  getSiteLearning(): boolean {
    return this.data.siteLearning !== false
  }

  setSiteLearning(on: boolean): boolean {
    this.data = { ...this.data, siteLearning: on === true }
    this.write()
    return this.data.siteLearning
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
      openLinksInQuickLook:
        typeof patch.openLinksInQuickLook === 'boolean' ? patch.openLinksInQuickLook : current.openLinksInQuickLook,
      tidyTabTitles: typeof patch.tidyTabTitles === 'boolean' ? patch.tidyTabTitles : current.tidyTabTitles,
      tidyDownloadNames:
        typeof patch.tidyDownloadNames === 'boolean' ? patch.tidyDownloadNames : current.tidyDownloadNames,
      warnBeforeQuit:
        typeof patch.warnBeforeQuit === 'boolean' ? patch.warnBeforeQuit : current.warnBeforeQuit,
      cleanAfterMinutes:
        typeof patch.cleanAfterMinutes === 'number' && Number.isFinite(patch.cleanAfterMinutes)
          ? Math.max(0, Math.min(1440, Math.round(patch.cleanAfterMinutes)))
          : current.cleanAfterMinutes,
      routes: Array.isArray(patch.routes) ? patch.routes.slice(0, 50) : current.routes,
      newWindowTarget:
        patch.newWindowTarget === undefined ? current.newWindowTarget : parseNewWindowTarget(patch.newWindowTarget)
    }
    this.data = { ...this.data, behaviour: next }
    this.write()
    return this.getBehaviour()
  }

  /** In-page translation preferences. */
  getTranslate(): Settings['translate'] {
    return structuredClone(this.data.translate)
  }

  setTranslate(patch: Partial<Settings['translate']>): Settings['translate'] {
    const saved = sanitizeTranslateSettings({ ...this.data.translate, ...patch })
    this.data = { ...this.data, translate: saved }
    this.write()
    return this.getTranslate()
  }

  setProvider(provider: ProviderConfig): void {
    const apiKey = provider.apiKey.trim() || this.data.provider.apiKey
    // Saved through the same normalization the file is read through: a person who types …/api and an
    // existing profile that already holds …/api both end up at …/api/v1, so the agent and the translator
    // ask the same endpoint - and it is the one the translator was already reaching successfully.
    const baseUrl = normalizeProviderBaseUrl(provider.baseUrl)
    const protocol = provider.protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-chat'
    const supportsImages = provider.supportsImages === true
    this.data = { ...this.data, provider: { ...provider, baseUrl, apiKey, protocol, supportsImages } }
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
    return providerConfigured(this.data.provider)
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

  /** Sites activity never records. Read as a copy: the recorder must not hold a stale list. */
  getActivityExcludedSites(): string[] {
    return [...this.data.activityExcludedSites]
  }

  /** Sites in-page translation remembers: manually translated, and never automatic. */
  getTranslateSites(): { auto: string[]; never: string[] } {
    return { auto: [...this.data.translateAutoSites], never: [...this.data.translateNeverSites] }
  }

  /**
   * Replace one or both site lists, normalised to hosts. A host is added once, whatever the caller
   * passed: the same site stored twice would be two rows in a UI that has one switch per site.
   */
  setTranslateSites(patch: { auto?: readonly string[]; never?: readonly string[] }): {
    auto: string[]
    never: string[]
  } {
    const auto = patch.auto === undefined ? this.data.translateAutoSites : normalizeSiteList(patch.auto)
    const never = patch.never === undefined ? this.data.translateNeverSites : normalizeSiteList(patch.never)
    this.data = { ...this.data, translateAutoSites: auto, translateNeverSites: never }
    this.write()
    return { auto: [...auto], never: [...never] }
  }

  setActivityExcludedSites(sites: readonly string[]): string[] {
    const kept = [...new Set(sites.map(normalizeSiteInput).filter((site) => site !== ''))].slice(0, 500)
    this.data = { ...this.data, activityExcludedSites: kept }
    this.write()
    return [...kept]
  }

  addActivityExcludedSite(site: string): string[] {
    const host = normalizeSiteInput(site)
    if (host === '') return this.getActivityExcludedSites()
    return this.setActivityExcludedSites([...this.data.activityExcludedSites, host])
  }

  /** The skills market URL and the list of sites whose selection bar is off. */
  getSkillsSettings(): { skillsMarketUrl: string; hiddenSelectionSites: string[] } {
    return {
      skillsMarketUrl: this.data.skillsMarketUrl,
      hiddenSelectionSites: [...this.data.hiddenSelectionSites]
    }
  }

  /**
   * Sanitised on write rather than trusted from the renderer: a URL must be http(s) or empty (empty
   * means "no market"), and a host list keeps lower-case host names only, without duplicates.
   */
  setSkillsSettings(patch: { skillsMarketUrl?: string; hiddenSelectionSites?: string[] }): {
    skillsMarketUrl: string
    hiddenSelectionSites: string[]
  } {
    let url = this.data.skillsMarketUrl
    if (patch.skillsMarketUrl !== undefined) {
      const trimmed = patch.skillsMarketUrl.trim()
      try {
        const parsed = new URL(trimmed)
        url = parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : ''
      } catch {
        url = ''
      }
    }
    let hidden = this.data.hiddenSelectionSites
    if (patch.hiddenSelectionSites !== undefined) {
      const seen = new Set<string>()
      hidden = patch.hiddenSelectionSites
        .filter((site): site is string => typeof site === 'string')
        .map((site) => site.trim().toLowerCase().replace(/^www\./, ''))
        .filter((site) => site !== '' && !seen.has(site) && seen.add(site) !== undefined)
        .slice(0, 500)
    }
    this.data = { ...this.data, skillsMarketUrl: url, hiddenSelectionSites: hidden }
    this.write()
    return this.getSkillsSettings()
  }

  hideSelectionSite(host: string): string[] {
    const site = host.trim().toLowerCase().replace(/^www\./, '')
    if (site === '') return this.getSkillsSettings().hiddenSelectionSites
    if (this.data.hiddenSelectionSites.includes(site)) return this.getSkillsSettings().hiddenSelectionSites
    return this.setSkillsSettings({ hiddenSelectionSites: [...this.data.hiddenSelectionSites, site] }).hiddenSelectionSites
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

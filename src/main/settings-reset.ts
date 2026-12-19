/**
 * Reset-to-defaults for the settings surface: one explicit table of resettable keys, and the one
 * path that writes them back.
 *
 * The defaults are not written down here. Every value comes from `SETTINGS_SCHEMA`, which in turn
 * reads `settings-rules.ts` (`APPEARANCE_DEFAULTS`, `BEHAVIOUR_DEFAULTS`), `proxy.ts`
 * (`PROXY_DEFAULTS`), `agent-models.ts`, `engine-models.ts` and the provider defaults. A second copy
 * of a default in this module would be a value that could drift from the one the store repairs to.
 *
 * What is deliberately absent: `provider.apiKey` (a reset must never erase a stored key), user lists
 * and data (site lists, route rules, MCP servers, profiles, extensions, sign-ins, schedules, logs),
 * probe results (default browser, update check), connection credentials (remote access) and
 * keybindings (the shortcuts pane has its own reset).
 */
import type {
  AppearanceSettings,
  BehaviourSettings,
  EngineModelMap,
  ProviderConfig,
  ProxySettings
} from '../shared/types'
import type { SettingsResetEntry, SettingsResetResult, SettingsResetTable } from '../shared/ipc'
import { SETTINGS_SCHEMA } from './settings-schema'
import type { FieldSpec } from './store-schema'
import type { SettingsStore } from './settings-store'

export type SettingsResetPage =
  | 'general'
  | 'browsing'
  | 'agent'
  | 'profiles'
  | 'privacy'
  | 'signins'
  | 'extensions'
  | 'schedule'

export interface SettingsResetKeySpec {
  readonly key: string
  readonly page: SettingsResetPage
  /** Whether the settings dialog draws a row for this key (false: stored preference, page reset only). */
  readonly row: boolean
}

/** The complete resettable table. Order is the table order tests and the settings surface read. */
export const SETTINGS_RESET_KEYS: readonly SettingsResetKeySpec[] = [
  { key: 'appearance.theme', page: 'general', row: true },
  { key: 'appearance.themeColor', page: 'general', row: true },
  { key: 'appearance.fontScale', page: 'general', row: true },
  { key: 'appearance.newTabUrl', page: 'general', row: true },
  { key: 'appearance.homepageUrl', page: 'general', row: true },
  { key: 'appearance.agentPanelOpen', page: 'general', row: true },
  { key: 'language', page: 'general', row: true },
  { key: 'restoreSession', page: 'general', row: false },
  { key: 'behaviour.sessionLayout', page: 'browsing', row: false },
  { key: 'behaviour.openLinksInQuickLook', page: 'browsing', row: true },
  { key: 'behaviour.tidyTabTitles', page: 'browsing', row: true },
  { key: 'behaviour.tidyDownloadNames', page: 'browsing', row: true },
  { key: 'behaviour.warnBeforeQuit', page: 'browsing', row: true },
  { key: 'behaviour.cleanAfterMinutes', page: 'browsing', row: true },
  { key: 'behaviour.newWindowTarget', page: 'browsing', row: true },
  { key: 'proxy.mode', page: 'browsing', row: true },
  { key: 'proxy.protocol', page: 'browsing', row: true },
  { key: 'proxy.host', page: 'browsing', row: true },
  { key: 'proxy.port', page: 'browsing', row: true },
  { key: 'proxy.pacUrl', page: 'browsing', row: true },
  { key: 'proxy.bypass', page: 'browsing', row: true },
  { key: 'proxy.webRtcPolicy', page: 'browsing', row: false },
  { key: 'provider.baseUrl', page: 'agent', row: true },
  { key: 'provider.model', page: 'agent', row: true },
  { key: 'provider.protocol', page: 'agent', row: true },
  { key: 'provider.supportsImages', page: 'agent', row: true },
  { key: 'agentModels.subagent', page: 'agent', row: true },
  { key: 'agentModels.background', page: 'agent', row: true },
  { key: 'agentModels.translate', page: 'agent', row: true },
  { key: 'siteLearning', page: 'agent', row: true },
  { key: 'engineModels', page: 'agent', row: false },
  { key: 'defaultEngine', page: 'agent', row: true },
  { key: 'agentTabLimit', page: 'agent', row: false },
  { key: 'skillsMarketUrl', page: 'schedule', row: false }
]

const clone = <T>(value: T): T => structuredClone(value)

const schemaSpec = (head: string): FieldSpec => {
  const spec = SETTINGS_SCHEMA[head]
  if (spec === undefined) throw new Error(`settings-reset: ${head} is not in SETTINGS_SCHEMA`)
  return spec
}

/**
 * The default for one table key, read from the schema the store repairs against. Nested provider
 * fields come from `nested`; block fields (`appearance.theme`, `agentModels.subagent`, …) come from
 * the block's own default object.
 */
export const settingsResetDefault = (key: string): unknown => {
  const parts = key.split('.')
  const head = parts[0]
  const tail = parts[1]
  if (head === undefined) throw new Error(`settings-reset: empty key`)
  const spec = schemaSpec(head)
  if (tail === undefined) return clone(spec.default)
  if (spec.nested !== undefined) {
    const child = spec.nested[tail]
    if (child !== undefined) return clone(child.default)
    throw new Error(`settings-reset: ${key} is not a schema field`)
  }
  const block = spec.default
  if (
    block !== null &&
    typeof block === 'object' &&
    !Array.isArray(block) &&
    Object.prototype.hasOwnProperty.call(block, tail)
  ) {
    return clone((block as Record<string, unknown>)[tail])
  }
  throw new Error(`settings-reset: ${key} is not a schema field`)
}

export const settingsResetTable = (): SettingsResetTable => {
  const entries: SettingsResetEntry[] = SETTINGS_RESET_KEYS.map((spec) => ({
    key: spec.key,
    page: spec.page,
    row: spec.row,
    value: settingsResetDefault(spec.key)
  }))
  const pages: Record<string, string[]> = {}
  for (const entry of entries) {
    const list = pages[entry.page] ?? []
    list.push(entry.key)
    pages[entry.page] = list
  }
  return { entries, pages }
}

export interface SettingsResetEffects {
  /** The settings store, read per call: null until bootstrap has opened the file. */
  settings: () => SettingsStore | null
  /** The agent process, told when the provider, model choices or site learning changed. */
  agent: () => { configure(provider: ProviderConfig): Promise<unknown> } | null
  /** The activity runtime, told when a model choice changed so a blocked run can retry. */
  activityRuntime: () => { modelsChanged(): void } | null
  /** Re-applies a saved proxy to every session (default, page and private). */
  applyProxyToSessions: (proxy: ProxySettings) => void
  /** The live windows, whose page views keep the quick-look link mode. */
  refreshLinkMode: () => void
  /** The shell's one broadcast channel - the renderer, the Little Window and the tray all listen. */
  broadcast: (event: unknown) => void
  /** Rebuilds the native application menu with the current language. */
  appMenu: { install: () => void }
}

const same = (left: unknown, right: unknown): boolean => {
  if (left === right) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((entry, index) => same(entry, right[index]))
  }
  if (typeof left !== 'object') return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && same(a[key], b[key]))
}

/**
 * Resets one key or every key of one page. The store's own setters do the writing, so validation,
 * persistence and the returned sanitised values stay in the one place that owns them.
 */
export const resetSettings = (
  deps: SettingsResetEffects,
  selector: { key?: string; page?: string }
): SettingsResetResult | null => {
  const store = deps.settings()
  if (store === null) return null

  let keys: string[]
  if (selector.key !== undefined) {
    if (!SETTINGS_RESET_KEYS.some((spec) => spec.key === selector.key)) return null
    keys = [selector.key]
  } else if (selector.page !== undefined) {
    keys = SETTINGS_RESET_KEYS.filter((spec) => spec.page === selector.page).map((spec) => spec.key)
  } else {
    return null
  }
  if (keys.length === 0) return null

  const before = store.get()
  const appearance: Record<string, unknown> = {}
  const behaviour: Record<string, unknown> = {}
  const proxy: Record<string, unknown> = {}
  const provider: Record<string, unknown> = {}
  const agentModels: Record<string, unknown> = {}
  const plain: Record<string, unknown> = {}

  for (const key of keys) {
    const value = settingsResetDefault(key)
    if (key.startsWith('appearance.')) appearance[key.slice('appearance.'.length)] = value
    else if (key.startsWith('behaviour.')) behaviour[key.slice('behaviour.'.length)] = value
    else if (key.startsWith('proxy.')) proxy[key.slice('proxy.'.length)] = value
    else if (key.startsWith('provider.')) provider[key.slice('provider.'.length)] = value
    else if (key.startsWith('agentModels.')) agentModels[key.slice('agentModels.'.length)] = value
    else if (key === 'language') store.setLanguage(typeof value === 'string' ? value : 'system')
    else if (key === 'siteLearning') store.setSiteLearning(value === true)
    else if (key === 'skillsMarketUrl') store.setSkillsSettings({ skillsMarketUrl: typeof value === 'string' ? value : '' })
    else if (key === 'restoreSession') plain.restoreSession = value === true
    else if (key === 'agentTabLimit') plain.agentTabLimit = typeof value === 'number' ? value : 20
    else if (key === 'engineModels') plain.engineModels = clone(value ?? {}) as EngineModelMap
    else if (key === 'defaultEngine') plain.defaultEngine = typeof value === 'string' ? value : ''
  }

  if (Object.keys(appearance).length > 0) store.setAppearance(appearance as Partial<AppearanceSettings>)
  if (Object.keys(behaviour).length > 0) store.setBehaviour(behaviour as Partial<BehaviourSettings>)
  if (Object.keys(proxy).length > 0) store.setProxy({ ...store.getProxy(), ...proxy } as ProxySettings)
  if (Object.keys(provider).length > 0) {
    // `apiKey` is carried over explicitly: a reset of the address or model must never clear a key.
    const current = store.get().provider
    store.setProvider({ ...current, ...provider, apiKey: current.apiKey } as ProviderConfig)
  }
  if (Object.keys(agentModels).length > 0) store.setAgentModels(agentModels)
  if (Object.keys(plain).length > 0) store.patch(plain)

  const after = store.get()
  const languageChanged = before.language !== after.language
  const openLinksChanged = before.behaviour.openLinksInQuickLook !== after.behaviour.openLinksInQuickLook
  const proxyChanged = !same(before.proxy, after.proxy)
  const providerChanged = !same(before.provider, after.provider)
  const agentModelsChanged = !same(before.agentModels, after.agentModels)
  const siteLearningChanged = before.siteLearning !== after.siteLearning
  const anythingChanged = !same(before, after)

  if (openLinksChanged) deps.refreshLinkMode()
  if (proxyChanged) deps.applyProxyToSessions(after.proxy)
  if (providerChanged || agentModelsChanged || siteLearningChanged) {
    void deps.agent()?.configure(after.provider).catch(() => undefined)
  }
  if (agentModelsChanged) deps.activityRuntime()?.modelsChanged()
  if (anythingChanged) deps.broadcast({ type: 'settings', settings: store.publicPath() })
  if (languageChanged) deps.appMenu.install()

  return {
    reset: keys,
    settings: store.publicPath(),
    appearance: store.getAppearance(),
    behaviour: store.getBehaviour(),
    proxy: store.getProxy()
  }
}

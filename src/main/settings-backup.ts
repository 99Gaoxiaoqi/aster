/**
 * Settings backup (export / import / undo): the pure half, with no Electron or filesystem imports so a
 * plain Node test can exercise every rule without a window.
 *
 * The whitelist is `SETTINGS_RESET_KEYS` - the same 34 keys the reset page uses - and it is generated
 * from that table, never from `SETTINGS_SCHEMA`: the schema is the whole file (including `provider.apiKey`
 * and user lists), while reset and backup share exactly the preferences a person can retype.
 *
 * Preview and apply share one normalisation: every block is run through the same sanitizer the store
 * itself uses on write, so the value a preview promises is the value that lands on disk. The preview is
 * therefore computed by simulating the write on a copy of the settings and diffing only the 34 whitelist
 * keys - including collateral clears (a proxy mode switch clears the host it no longer uses), which are
 * listed, applied and undone like every other changed key.
 */
import type {
  AppearanceSettings,
  BehaviourSettings,
  EngineModelMap,
  ProviderConfig,
  ProxySettings,
  Settings
} from '../shared/types'
import { THEME_COLORS } from '../shared/types'
import { WEBRTC_POLICIES } from '../shared/webrtc-policy'
import { normalizeProviderBaseUrl } from '../shared/provider-endpoint'
import {
  SETTINGS_BACKUP_FORMAT,
  SETTINGS_BACKUP_KEY_COUNT,
  SETTINGS_BACKUP_LABELS,
  SETTINGS_BACKUP_MAX_BYTES,
  SETTINGS_BACKUP_SECRET_KEY,
  SETTINGS_BACKUP_UNDO_MS,
  SETTINGS_BACKUP_VERSION,
  type SettingsBackupApplyResult,
  type SettingsBackupChange,
  type SettingsBackupExportResult,
  type SettingsBackupFileError,
  type SettingsBackupPreview,
  type SettingsBackupPreviewResult,
  type SettingsBackupSkip,
  type SettingsBackupSkipReason,
  type SettingsBackupUndoResult
} from '../shared/settings-backup'
import { sanitizeAgentModels } from './agent-models'
import { sanitizeDefaultEngine, sanitizeEngineModels } from './engine-models'
import { sanitizeProxy } from './proxy'
import { sanitizeAppearance } from './settings-rules'
import { SETTINGS_RESET_KEYS, type SettingsResetEffects } from './settings-reset'

/** The same effect doors reset uses: a backup write has to tell the same listeners a reset tells. */
export type SettingsBackupEffects = SettingsResetEffects

export interface SettingsBackupFile {
  format: typeof SETTINGS_BACKUP_FORMAT
  version: typeof SETTINGS_BACKUP_VERSION
  exportedAt: string
  settings: Record<string, unknown>
}

export interface SettingsBackupWrite {
  key: string
  value: unknown
}

export interface ParsedSettingsBackup {
  ok: true
  settings: Record<string, unknown>
}

export interface ParseSettingsBackupFailure {
  ok: false
  error: SettingsBackupFileError
}

type FieldCheck = { ok: true; value: unknown } | { ok: false; reason: SettingsBackupSkipReason }

/** The 34 keys, in table order, generated from the reset table (one list, two features). */
export const settingsBackupKeys = (): string[] => SETTINGS_RESET_KEYS.map((spec) => spec.key)

/** A key is a secret when it is `provider.apiKey` or names a credential-like leaf. */
export const isSecretSettingsKey = (key: string): boolean =>
  key === SETTINGS_BACKUP_SECRET_KEY || /(^|\.)(apiKey|password|passwd|secret|token|credential|credentials)$/i.test(key)

/** The readable fallback a preview carries; the renderer localises by key for the language on screen. */
export const settingsBackupLabel = (key: string): string => SETTINGS_BACKUP_LABELS[key]?.en ?? key

/**
 * Export refuses to build a file when the whitelist stopped being exactly 34 distinct non-secret keys.
 * Failing closed is the point: a key added to reset without a look at backup would otherwise leave with
 * the next export silently.
 */
export const assertSettingsBackupKeys = (keys: readonly string[]): void => {
  if (keys.length !== SETTINGS_BACKUP_KEY_COUNT) {
    throw new Error(`settings-backup: expected ${SETTINGS_BACKUP_KEY_COUNT} keys, got ${keys.length}`)
  }
  if (new Set(keys).size !== keys.length) throw new Error('settings-backup: duplicate key in the whitelist')
  for (const key of keys) {
    if (isSecretSettingsKey(key)) throw new Error(`settings-backup: secret key ${key} is in the whitelist`)
  }
}

/** Reads one dotted key out of a settings snapshot (a copy, so callers cannot mutate the store's). */
export const settingsValueAt = (settings: Settings, key: string): unknown => {
  let current: unknown = settings
  for (const part of key.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return structuredClone(current)
}

/** Deep structural equality for JSON-shaped values. */
export const sameSettingsValue = (left: unknown, right: unknown): boolean => {
  if (left === right) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((entry, index) => sameSettingsValue(entry, right[index]))
  }
  if (typeof left !== 'object') return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameSettingsValue(a[key], b[key]))
}

const plainObject = (raw: unknown): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)

/** The file shape: format, version 1, ISO timestamp and the flat dotted settings map. */
export const buildSettingsBackup = (settings: Settings, now: Date = new Date()): SettingsBackupFile => {
  const keys = settingsBackupKeys()
  assertSettingsBackupKeys(keys)
  const values: Record<string, unknown> = {}
  for (const key of keys) {
    if (isSecretSettingsKey(key)) throw new Error(`settings-backup: refusing to export secret key ${key}`)
    const value = settingsValueAt(settings, key)
    if (value === undefined) throw new Error(`settings-backup: ${key} has no stored value`)
    values[key] = value
  }
  return {
    format: SETTINGS_BACKUP_FORMAT,
    version: SETTINGS_BACKUP_VERSION,
    exportedAt: now.toISOString(),
    settings: values
  }
}

export const serializeSettingsBackup = (settings: Settings, now: Date = new Date()): string =>
  `${JSON.stringify(buildSettingsBackup(settings, now), null, 2)}\n`

/** Whole-file validation: anything wrong here writes nothing at all. */
export const parseSettingsBackup = (
  text: string,
  byteLength: number = Buffer.byteLength(text, 'utf8')
): ParsedSettingsBackup | ParseSettingsBackupFailure => {
  if (byteLength > SETTINGS_BACKUP_MAX_BYTES) return { ok: false, error: 'too-large' }
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { ok: false, error: 'not-json' }
  }
  if (!plainObject(raw)) return { ok: false, error: 'not-aster-settings' }
  if (raw.format !== SETTINGS_BACKUP_FORMAT) return { ok: false, error: 'not-aster-settings' }
  if (raw.version !== SETTINGS_BACKUP_VERSION) return { ok: false, error: 'unsupported-version' }
  if (!plainObject(raw.settings)) return { ok: false, error: 'missing-settings' }
  return { ok: true, settings: raw.settings }
}

const ENUM_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'appearance.theme': ['light', 'dark', 'system'],
  'appearance.themeColor': THEME_COLORS,
  language: ['system', 'zh-CN', 'en'],
  'behaviour.sessionLayout': ['shared', 'split'],
  'behaviour.newWindowTarget': ['little', 'tab'],
  'proxy.mode': ['system', 'direct', 'fixed', 'pac'],
  'proxy.protocol': ['http', 'https', 'socks4', 'socks5'],
  'proxy.webRtcPolicy': WEBRTC_POLICIES,
  'provider.protocol': ['openai-chat', 'anthropic-messages']
}

const BOOLEAN_FIELDS: ReadonlySet<string> = new Set([
  'appearance.agentPanelOpen',
  'restoreSession',
  'behaviour.openLinksInQuickLook',
  'behaviour.tidyTabTitles',
  'behaviour.tidyDownloadNames',
  'behaviour.warnBeforeQuit',
  'provider.supportsImages',
  'siteLearning'
])

const NUMBER_FIELDS: ReadonlySet<string> = new Set([
  'appearance.fontScale',
  'behaviour.cleanAfterMinutes',
  'proxy.port',
  'agentTabLimit'
])

const STRING_FIELDS: ReadonlySet<string> = new Set([
  'appearance.homepageUrl',
  'appearance.newTabUrl',
  'defaultEngine',
  'provider.baseUrl',
  'provider.model',
  'proxy.bypass',
  'proxy.host',
  'proxy.pacUrl',
  'skillsMarketUrl'
])

/**
 * One key against its type (and, where the store would otherwise silently rewrite or fall back, its
 * domain). A wrong JSON type is `type-mismatch`; a right-typed unusable value is `invalid-value`.
 */
export const validateSettingsBackupValue = (key: string, raw: unknown): FieldCheck => {
  const allowed = ENUM_FIELDS[key]
  if (allowed !== undefined) {
    if (typeof raw !== 'string') return { ok: false, reason: 'type-mismatch' }
    if (!allowed.includes(raw)) return { ok: false, reason: 'invalid-value' }
    return { ok: true, value: raw }
  }
  if (BOOLEAN_FIELDS.has(key)) {
    return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, reason: 'type-mismatch' }
  }
  if (NUMBER_FIELDS.has(key)) {
    if (typeof raw !== 'number') return { ok: false, reason: 'type-mismatch' }
    if (!Number.isFinite(raw)) return { ok: false, reason: 'invalid-value' }
    if (key === 'agentTabLimit' && (!Number.isInteger(raw) || raw < 1)) {
      return { ok: false, reason: 'invalid-value' }
    }
    // The store's own sanitizers clamp/round the remaining numbers; the preview shows their result.
    return { ok: true, value: raw }
  }
  if (STRING_FIELDS.has(key)) {
    if (typeof raw !== 'string') return { ok: false, reason: 'type-mismatch' }
    if (key === 'appearance.newTabUrl' || key === 'appearance.homepageUrl') {
      if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: 'invalid-value' }
      const trimmed = raw.trim()
      if (/[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.length > 2048) return { ok: false, reason: 'invalid-value' }
      return { ok: true, value: trimmed }
    }
    if (key === 'provider.baseUrl') {
      if (/[\u0000-\u001f]/.test(raw)) return { ok: false, reason: 'invalid-value' }
      return { ok: true, value: normalizeProviderBaseUrl(raw) }
    }
    if (key === 'defaultEngine') return { ok: true, value: sanitizeDefaultEngine(raw) }
    if (key === 'skillsMarketUrl') {
      const trimmed = raw.trim()
      if (trimmed === '') return { ok: true, value: '' }
      try {
        const url = new URL(trimmed)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'invalid-value' }
      } catch {
        return { ok: false, reason: 'invalid-value' }
      }
      return { ok: true, value: trimmed }
    }
    return { ok: true, value: raw }
  }
  if (key === 'engineModels') {
    if (!plainObject(raw)) return { ok: false, reason: 'type-mismatch' }
    for (const value of Object.values(raw)) {
      if (typeof value !== 'string') return { ok: false, reason: 'type-mismatch' }
    }
    return { ok: true, value: sanitizeEngineModels(raw) }
  }
  if (key.startsWith('agentModels.')) {
    if (!plainObject(raw)) return { ok: false, reason: 'type-mismatch' }
    if (raw.engineId !== undefined && typeof raw.engineId !== 'string') return { ok: false, reason: 'type-mismatch' }
    if (raw.model !== undefined && typeof raw.model !== 'string') return { ok: false, reason: 'type-mismatch' }
    return { ok: true, value: { engineId: raw.engineId ?? '', model: raw.model ?? '' } }
  }
  return { ok: false, reason: 'unknown-key' }
}

const applyBehaviourFields = (
  current: BehaviourSettings,
  patch: Record<string, unknown>
): BehaviourSettings => {
  const next = { ...current }
  if (patch.sessionLayout === 'shared' || patch.sessionLayout === 'split') next.sessionLayout = patch.sessionLayout
  if (typeof patch.openLinksInQuickLook === 'boolean') next.openLinksInQuickLook = patch.openLinksInQuickLook
  if (typeof patch.tidyTabTitles === 'boolean') next.tidyTabTitles = patch.tidyTabTitles
  if (typeof patch.tidyDownloadNames === 'boolean') next.tidyDownloadNames = patch.tidyDownloadNames
  if (typeof patch.warnBeforeQuit === 'boolean') next.warnBeforeQuit = patch.warnBeforeQuit
  if (typeof patch.cleanAfterMinutes === 'number' && Number.isFinite(patch.cleanAfterMinutes)) {
    next.cleanAfterMinutes = Math.max(0, Math.min(1440, Math.round(patch.cleanAfterMinutes)))
  }
  if (patch.newWindowTarget === 'little' || patch.newWindowTarget === 'tab') {
    next.newWindowTarget = patch.newWindowTarget
  }
  return next
}

const applyProviderFields = (current: ProviderConfig, patch: Record<string, unknown>): ProviderConfig => {
  const next = { ...current }
  if (typeof patch.baseUrl === 'string') next.baseUrl = normalizeProviderBaseUrl(patch.baseUrl)
  if (typeof patch.model === 'string') next.model = patch.model
  if (patch.protocol === 'openai-chat' || patch.protocol === 'anthropic-messages') next.protocol = patch.protocol
  if (typeof patch.supportsImages === 'boolean') next.supportsImages = patch.supportsImages
  return next
}

/** The settings after applying the already-validated values, through the store's own sanitizers. */
const simulateNextSettings = (current: Settings, valid: ReadonlyMap<string, unknown>): Settings => {
  const next = structuredClone(current)
  const appearance: Record<string, unknown> = {}
  const behaviour: Record<string, unknown> = {}
  const proxy: Record<string, unknown> = {}
  const provider: Record<string, unknown> = {}
  const agentModels: Record<string, unknown> = {}
  for (const [key, value] of valid) {
    if (key.startsWith('appearance.')) appearance[key.slice('appearance.'.length)] = value
    else if (key.startsWith('behaviour.')) behaviour[key.slice('behaviour.'.length)] = value
    else if (key.startsWith('proxy.')) proxy[key.slice('proxy.'.length)] = value
    else if (key.startsWith('provider.')) provider[key.slice('provider.'.length)] = value
    else if (key.startsWith('agentModels.')) agentModels[key.slice('agentModels.'.length)] = value
    else if (key === 'language') next.language = value as Settings['language']
    else if (key === 'restoreSession') next.restoreSession = value as boolean
    else if (key === 'siteLearning') next.siteLearning = value as boolean
    else if (key === 'skillsMarketUrl') next.skillsMarketUrl = value as string
    else if (key === 'engineModels') next.engineModels = value as EngineModelMap
    else if (key === 'defaultEngine') next.defaultEngine = value as string
    else if (key === 'agentTabLimit') next.agentTabLimit = value as number
  }
  if (Object.keys(appearance).length > 0) {
    next.appearance = sanitizeAppearance({ ...next.appearance, ...appearance })
  }
  if (Object.keys(behaviour).length > 0) next.behaviour = applyBehaviourFields(next.behaviour, behaviour)
  if (Object.keys(proxy).length > 0) next.proxy = sanitizeProxy({ ...next.proxy, ...proxy })
  if (Object.keys(provider).length > 0) next.provider = applyProviderFields(next.provider, provider)
  if (Object.keys(agentModels).length > 0) {
    next.agentModels = sanitizeAgentModels({ ...next.agentModels, ...agentModels })
  }
  return next
}

/**
 * The preview: every key in the file is classified (secret / unknown / wrong type / valid), the valid
 * ones are simulated onto a copy of the current settings, and the difference across the 34 whitelist
 * keys is what the dialog lists. `unchanged` counts valid provided keys that would stay as they are.
 */
export const buildSettingsBackupPreview = (
  current: Settings,
  incoming: Record<string, unknown>
): SettingsBackupPreview => {
  const keys = settingsBackupKeys()
  assertSettingsBackupKeys(keys)
  const allowed = new Set(keys)
  const skipped: SettingsBackupSkip[] = []
  const valid = new Map<string, unknown>()
  for (const [key, raw] of Object.entries(incoming)) {
    if (isSecretSettingsKey(key)) {
      skipped.push({ key, reason: 'secret' })
      continue
    }
    if (!allowed.has(key)) {
      skipped.push({ key, reason: 'unknown-key' })
      continue
    }
    const checked = validateSettingsBackupValue(key, raw)
    if (!checked.ok) {
      skipped.push({ key, reason: checked.reason })
      continue
    }
    valid.set(key, checked.value)
  }
  const next = simulateNextSettings(current, valid)
  const changes: SettingsBackupChange[] = []
  let unchanged = 0
  for (const key of keys) {
    const before = settingsValueAt(current, key)
    const after = settingsValueAt(next, key)
    if (!sameSettingsValue(before, after)) {
      changes.push({ key, label: settingsBackupLabel(key), from: before, to: after })
    } else if (valid.has(key)) {
      unchanged += 1
    }
  }
  return { changes, unchanged, skipped }
}

/**
 * Writes the given key/value pairs through the store's own setters, then tells the same listeners a
 * reset tells. Returns false when the store is not open yet.
 */
export const applySettingsBackupEntries = (
  deps: SettingsBackupEffects,
  entries: readonly SettingsBackupWrite[]
): boolean => {
  const store = deps.settings()
  if (store === null) return false
  const before = store.get()
  const appearance: Record<string, unknown> = {}
  const behaviour: Record<string, unknown> = {}
  const proxy: Record<string, unknown> = {}
  const provider: Record<string, unknown> = {}
  const agentModels: Record<string, unknown> = {}
  const plain: Record<string, unknown> = {}

  for (const { key, value } of entries) {
    if (key.startsWith('appearance.')) appearance[key.slice('appearance.'.length)] = value
    else if (key.startsWith('behaviour.')) behaviour[key.slice('behaviour.'.length)] = value
    else if (key.startsWith('proxy.')) proxy[key.slice('proxy.'.length)] = value
    else if (key.startsWith('provider.')) provider[key.slice('provider.'.length)] = value
    else if (key.startsWith('agentModels.')) agentModels[key.slice('agentModels.'.length)] = value
    else if (key === 'language') store.setLanguage(typeof value === 'string' ? value : 'system')
    else if (key === 'siteLearning') store.setSiteLearning(value === true)
    else if (key === 'skillsMarketUrl') {
      store.setSkillsSettings({ skillsMarketUrl: typeof value === 'string' ? value : '' })
    } else if (key === 'restoreSession') plain.restoreSession = value === true
    else if (key === 'agentTabLimit') plain.agentTabLimit = typeof value === 'number' ? value : 20
    else if (key === 'engineModels') plain.engineModels = structuredClone(value ?? {}) as EngineModelMap
    else if (key === 'defaultEngine') plain.defaultEngine = typeof value === 'string' ? value : ''
  }

  if (Object.keys(appearance).length > 0) store.setAppearance(appearance as Partial<AppearanceSettings>)
  if (Object.keys(behaviour).length > 0) store.setBehaviour(behaviour as Partial<BehaviourSettings>)
  if (Object.keys(proxy).length > 0) store.setProxy({ ...store.getProxy(), ...proxy } as ProxySettings)
  if (Object.keys(provider).length > 0) {
    // `apiKey` is carried over explicitly, exactly as the reset path does: a backup never holds a key,
    // and importing a model address must never clear the one already stored.
    const current = store.get().provider
    store.setProvider({ ...current, ...provider, apiKey: current.apiKey } as ProviderConfig)
  }
  if (Object.keys(agentModels).length > 0) store.setAgentModels(agentModels)
  if (Object.keys(plain).length > 0) store.patch(plain)

  const after = store.get()
  const languageChanged = before.language !== after.language
  const openLinksChanged = before.behaviour.openLinksInQuickLook !== after.behaviour.openLinksInQuickLook
  const proxyChanged = !sameSettingsValue(before.proxy, after.proxy)
  const providerChanged = !sameSettingsValue(before.provider, after.provider)
  const agentModelsChanged = !sameSettingsValue(before.agentModels, after.agentModels)
  const siteLearningChanged = before.siteLearning !== after.siteLearning
  const anythingChanged = !sameSettingsValue(before, after)

  if (openLinksChanged) deps.refreshLinkMode()
  if (proxyChanged) deps.applyProxyToSessions(after.proxy)
  if (providerChanged || agentModelsChanged || siteLearningChanged) {
    void deps.agent()?.configure(after.provider).catch(() => undefined)
  }
  if (agentModelsChanged) deps.activityRuntime()?.modelsChanged()
  if (anythingChanged) deps.broadcast({ type: 'settings', settings: store.publicPath() })
  if (languageChanged) deps.appMenu.install()
  return true
}

/**
 * The single-level undo snapshot an import keeps for `SETTINGS_BACKUP_UNDO_MS`. One import replaces the
 * previous snapshot (single level, like the toast); after the window the entries expire on their own.
 */
export class SettingsBackupUndo {
  private entries: readonly SettingsBackupWrite[] | null = null
  private handle: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly ttlMs: number = SETTINGS_BACKUP_UNDO_MS) {}

  keep(entries: readonly SettingsBackupWrite[]): void {
    this.clear()
    this.entries = entries.map((entry) => ({ key: entry.key, value: structuredClone(entry.value) }))
    this.handle = setTimeout(() => {
      this.entries = null
      this.handle = null
    }, this.ttlMs)
    const timer = this.handle as { unref?: () => void }
    if (typeof timer.unref === 'function') timer.unref()
  }

  /** Takes the snapshot and drops it (one undo per import). Null when nothing or expired. */
  take(): SettingsBackupWrite[] | null {
    this.clear()
    const entries = this.entries
    this.entries = null
    return entries === null
      ? null
      : entries.map((entry) => ({ key: entry.key, value: structuredClone(entry.value) }))
  }

  drop(): void {
    this.clear()
    this.entries = null
  }

  private clear(): void {
    if (this.handle !== null) {
      clearTimeout(this.handle)
      this.handle = null
    }
  }
}

export type SettingsBackupSaveOutcome = { status: 'saved' } | { status: 'cancelled' } | { status: 'failed' }
export type SettingsBackupOpenOutcome =
  | { status: 'text'; text: string; size: number }
  | { status: 'cancelled' }
  | { status: 'failed' }

/** The two file pickers, injected so the controller can be driven without Electron. */
export interface SettingsBackupIo {
  now?: () => Date
  /** Shows the save dialog and writes the text; `suggestedName` is already stamped. */
  saveText(text: string, suggestedName: string, language: string): Promise<SettingsBackupSaveOutcome>
  /** Shows the open dialog and reads the file; `size` is the file's byte size when known. */
  openText(language: string): Promise<SettingsBackupOpenOutcome>
}

export interface SettingsBackupController {
  exportNow(): Promise<SettingsBackupExportResult>
  previewNow(): Promise<SettingsBackupPreviewResult>
  applyNow(): SettingsBackupApplyResult
  undoNow(): SettingsBackupUndoResult
}

/**
 * The whole export / preview / apply / undo state machine, independent of Electron and the disk.
 *
 * `apply` commits the last successful preview this controller produced and nothing else; a new preview
 * (or any outcome that is not `ready`) drops the previous plan. The undo snapshot is taken at apply
 * time from the values actually in the store, so an undo restores what the import replaced rather than
 * what an earlier preview happened to see.
 */
export const createSettingsBackupController = (
  deps: SettingsBackupEffects,
  io: SettingsBackupIo
): SettingsBackupController => {
  const now = io.now ?? (() => new Date())
  const undo = new SettingsBackupUndo()
  let pending: SettingsBackupPreview | null = null

  return {
    async exportNow(): Promise<SettingsBackupExportResult> {
      const store = deps.settings()
      if (store === null) return { status: 'error', error: 'no-store' }
      let text: string
      let at: Date
      try {
        at = now()
        text = serializeSettingsBackup(store.get(), at)
      } catch {
        return { status: 'error', error: 'invalid-export' }
      }
      const stamp = at.toISOString().slice(0, 10)
      const outcome = await io.saveText(text, `aster-settings-${stamp}.json`, store.get().language)
      if (outcome.status === 'cancelled') return { status: 'cancelled' }
      if (outcome.status === 'failed') return { status: 'error', error: 'write-failed' }
      return { status: 'exported', count: SETTINGS_BACKUP_KEY_COUNT }
    },

    async previewNow(): Promise<SettingsBackupPreviewResult> {
      pending = null
      const store = deps.settings()
      if (store === null) return { status: 'error', error: 'no-store' }
      const opened = await io.openText(store.get().language)
      if (opened.status === 'cancelled') return { status: 'cancelled' }
      if (opened.status === 'failed') return { status: 'error', error: 'read-failed' }
      const parsed = parseSettingsBackup(opened.text, Math.max(opened.size, Buffer.byteLength(opened.text, 'utf8')))
      if (!parsed.ok) return { status: 'error', error: parsed.error }
      const current = deps.settings()
      if (current === null) return { status: 'error', error: 'no-store' }
      const preview = buildSettingsBackupPreview(current.get(), parsed.settings)
      pending = preview
      return { status: 'ready', preview }
    },

    applyNow(): SettingsBackupApplyResult {
      const plan = pending
      pending = null
      if (plan === null) return { status: 'error', error: 'nothing-to-import' }
      const store = deps.settings()
      if (store === null) return { status: 'error', error: 'no-store' }
      const allowed = new Set(settingsBackupKeys())
      const entries: SettingsBackupWrite[] = []
      const snapshot: SettingsBackupWrite[] = []
      for (const change of plan.changes) {
        if (!allowed.has(change.key) || isSecretSettingsKey(change.key)) continue
        const checked = validateSettingsBackupValue(change.key, change.to)
        if (!checked.ok) continue
        snapshot.push({ key: change.key, value: settingsValueAt(store.get(), change.key) })
        entries.push({ key: change.key, value: checked.value })
      }
      if (entries.length === 0) return { status: 'applied', applied: 0 }
      undo.keep(snapshot)
      if (!applySettingsBackupEntries(deps, entries)) {
        undo.drop()
        return { status: 'error', error: 'no-store' }
      }
      return { status: 'applied', applied: entries.length }
    },

    undoNow(): SettingsBackupUndoResult {
      const entries = undo.take()
      if (entries === null) return { status: 'error', error: 'nothing-to-undo' }
      if (!applySettingsBackupEntries(deps, entries)) return { status: 'error', error: 'no-store' }
      return { status: 'undone', restored: entries.length }
    }
  }
}

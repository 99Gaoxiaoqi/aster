/**
 * The settings file's structure: which keys exist, and what happens to the rest.
 *
 * `settings-store.ts` merges its file over the defaults with a spread - `{ ...DEFAULTS, ...parsed }` -
 * which is correct about *defaults* and wrong about *containment*: a key this build does not know
 * survives the read and is written back on the next save, so one old version's assumption outlives
 * every later version. Nothing breaks; the value is indistinguishable from one this build wrote.
 *
 * This file states the structure. It deliberately does **not** restate the value rules: `appearance`
 * and `proxy` already have `sanitizeAppearance` and `sanitizeProxy`, both tested. A second copy of
 * those bounds would be one more thing to keep in step, so the schema calls them instead
 * (`kind: 'custom'`) and compares their answer with the file to decide whether to report a repair.
 *
 * ## The failure this must not cause
 *
 * `provider.apiKey` is **written to disk** (`writeJsonFileAtomic` writes the whole record, mode 0600).
 * A schema that forgot it would not merely lose a value - the next save would erase the user's key
 * and the app would look unconfigured. So the completeness of this file is pinned by a test whose
 * fixture is typed `Settings`: the compiler refuses to compile the fixture while a field is missing
 * from the fixture, and the assertion fails if the schema drops a field the fixture has. One guard on
 * each side, because a schema's sin is always silence.
 */
import type { BehaviourSettings, Settings } from '../shared/types'
import { DEFAULT_REMOTE_AUTO_OFF, REMOTE_TUNNELS } from '../shared/remote'
import { APPEARANCE_DEFAULTS, BEHAVIOUR_DEFAULTS, sanitizeAppearance } from './settings-rules'
import { parseLayout } from './session-partition'
import { PROXY_DEFAULTS, sanitizeProxy } from './proxy'
import { DEFAULT_AGENT_MODELS, sanitizeAgentModels } from './agent-models'
import { DEFAULT_ENGINE_MODELS, NO_DEFAULT_ENGINE, sanitizeDefaultEngine, sanitizeEngineModels } from './engine-models'
import { parseWithSchema, type ParsedStore, type Schema } from './store-schema'
import { parseNewWindowTarget } from '../shared/window-model'
import { DEFAULT_PROVIDER_BASE_URL, normalizeProviderBaseUrl } from '../shared/provider-endpoint'
import { sanitizeTranslateSettings } from '../shared/inpage-translate'

/**
 * `firstRunDone` defaults to **true** on a read, which contradicts `DEFAULTS.firstRunDone = false`.
 *
 * That is not an oversight. A settings file that does not mention the key was written before the
 * wizard existed, and an upgrade is not a first run: showing a welcome screen over somebody's
 * existing profile reads as a bug. A *missing file* never reaches this schema - the store's own
 * fallback answers for that case with `false`.
 */
export const SETTINGS_SCHEMA: Schema = {
  provider: {
    kind: 'object',
    default: {},
    nested: {
      // Read through the one normalization: a profile written before "the base URL ends at the version
      // segment" (…/api) is upgraded once here, so its agent and translator keep pointing at the address
      // that worked. The default is the normalized shape already, and an empty address stays empty.
      baseUrl: {
        kind: 'custom',
        default: DEFAULT_PROVIDER_BASE_URL,
        parse: (raw: unknown) =>
          normalizeProviderBaseUrl(typeof raw === 'string' ? raw : DEFAULT_PROVIDER_BASE_URL)
      },
      apiKey: { kind: 'string', default: '' },
      model: { kind: 'string', default: 'gpt-4.1-mini' },
      protocol: { kind: 'enum', values: ['openai-chat', 'anthropic-messages'], default: 'openai-chat' },
      supportsImages: { kind: 'boolean', default: false }
    }
  },
  language: { kind: 'enum', values: ['system', 'zh-CN', 'en'], default: 'system' },
  restoreSession: { kind: 'boolean', default: true },
  firstRunDone: { kind: 'boolean', default: true },
  agentTabLimit: { kind: 'integer', default: 20, min: 1 },
  appearance: { kind: 'custom', default: APPEARANCE_DEFAULTS, parse: sanitizeAppearance },
  behaviour: { kind: 'custom', default: BEHAVIOUR_DEFAULTS, parse: sanitizeBehaviour },
  proxy: { kind: 'custom', default: PROXY_DEFAULTS, parse: sanitizeProxy },
  agentModels: { kind: 'custom', default: DEFAULT_AGENT_MODELS, parse: sanitizeAgentModels },
  engineModels: { kind: 'custom', default: DEFAULT_ENGINE_MODELS, parse: sanitizeEngineModels },
  defaultEngine: { kind: 'custom', default: NO_DEFAULT_ENGINE, parse: sanitizeDefaultEngine },
  siteLearning: { kind: 'boolean', default: true },
  skillsMarketUrl: { kind: 'string', default: '' },
  hiddenSelectionSites: { kind: 'stringArray', default: [], limit: 500 },
  translateAutoSites: { kind: 'stringArray', default: [], limit: 500 },
  translateNeverSites: { kind: 'stringArray', default: [], limit: 500 },
  activityExcludedSites: { kind: 'stringArray', default: [], limit: 500 },
  // Remote access is off until Settings › Remote access turns it on. The Profile is stored here
  // rather than in the secrets file because it is a choice, not a secret; the key and tunnel token
  // are encrypted separately (main/remote-secrets.ts) and never appear in settings.json.
  remoteAccess: { kind: 'boolean', default: false },
  remoteProfileId: { kind: 'string', default: '' },
  remoteOwnProfileId: { kind: 'string', default: '' },
  remoteTunnel: { kind: 'enum', values: REMOTE_TUNNELS, default: 'quick' },
  remoteHostname: { kind: 'string', default: '' },
  remoteAutoOffHours: { kind: 'integer', default: DEFAULT_REMOTE_AUTO_OFF, min: 0, max: 720 },
  translate: {
    kind: 'custom',
    default: { always: [], never: [] },
    parse: sanitizeTranslateSettings,
    // Every settings.json written before this build carries `display`; it drew nothing, so it is gone.
    retired: ['display']
  }
}

/**
 * `behaviour` has no read-side sanitizer today: the store spreads the file over the defaults and lets
 * the file's block replace the default one wholesale. Two consequences that are worth naming, because
 * this function is the only place they are fixed:
 *
 * - unknown keys inside the block survive, so an old field outlives the version that wrote it;
 * - a malformed `routes` (a string, an object, `null`) reaches `getBehaviour()`'s `.map` and throws on
 *   the first read of that setting - a file that opens fine can still break the app.
 *
 * So this rebuilds the block field by field, reusing `parseLayout` for the one field that already has
 * a rule, and keeping the 50-rule cap the setter uses (a file with 5000 rules is not a settings file).
 */
function sanitizeBehaviour(raw: unknown): BehaviourSettings {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...BEHAVIOUR_DEFAULTS }
  const source = raw as Record<string, unknown>
  const minutes = source.cleanAfterMinutes
  return {
    sessionLayout: parseLayout(source.sessionLayout),
    openLinksInQuickLook:
      typeof source.openLinksInQuickLook === 'boolean'
        ? source.openLinksInQuickLook
        : BEHAVIOUR_DEFAULTS.openLinksInQuickLook,
    tidyTabTitles: typeof source.tidyTabTitles === 'boolean' ? source.tidyTabTitles : BEHAVIOUR_DEFAULTS.tidyTabTitles,
    tidyDownloadNames:
      typeof source.tidyDownloadNames === 'boolean' ? source.tidyDownloadNames : BEHAVIOUR_DEFAULTS.tidyDownloadNames,
    warnBeforeQuit:
      typeof source.warnBeforeQuit === 'boolean' ? source.warnBeforeQuit : BEHAVIOUR_DEFAULTS.warnBeforeQuit,
    cleanAfterMinutes:
      typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0
        ? Math.round(minutes)
        : BEHAVIOUR_DEFAULTS.cleanAfterMinutes,
    routes: readRoutes(source.routes),
    newWindowTarget: parseNewWindowTarget(source.newWindowTarget)
  }
}

const MAX_ROUTES = 50

/** Stored rules, one by one: an entry that cannot be replayed is dropped, the rest are kept. */
const readRoutes = (raw: unknown): BehaviourSettings['routes'] => {
  if (!Array.isArray(raw)) return []
  const routes: BehaviourSettings['routes'] = []
  for (const entry of raw) {
    if (routes.length >= MAX_ROUTES) break
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rule = entry as Record<string, unknown>
    if (typeof rule.pattern !== 'string' || rule.pattern.trim() === '') continue
    if (rule.kind !== 'external' && rule.kind !== 'rewrite') continue
    const pattern = rule.pattern
    const kind = rule.kind
    if (typeof rule.target === 'string') routes.push({ pattern, kind, target: rule.target })
    else routes.push({ pattern, kind })
  }
  return routes
}

/**
 * Reads a settings file against the structure.
 *
 * The store calls this inside `readJsonFile`'s parse callback and prints the report; a repair nobody
 * can see is the same failure as no repair at all.
 */
export const readSettings = (raw: unknown): ParsedStore<Settings> =>
  parseWithSchema(SETTINGS_SCHEMA, raw) as unknown as ParsedStore<Settings>

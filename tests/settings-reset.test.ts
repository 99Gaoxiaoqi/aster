/**
 * @kind regression
 *
 * Settings reset-to-defaults (#257): the explicit resettable key table, the one main-side write
 * path, and the renderer pieces that show the page/item reset controls and the shortcut conflict
 * notes. Defaults come from the schema/store sources, never from a renderer copy.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  SETTINGS_RESET_KEYS,
  resetSettings,
  settingsResetDefault,
  settingsResetTable,
  type SettingsResetEffects
} from '../src/main/settings-reset'
import { SettingsStore } from '../src/main/settings-store'
import { APPEARANCE_DEFAULTS, BEHAVIOUR_DEFAULTS } from '../src/main/settings-rules'
import { PROXY_DEFAULTS } from '../src/main/proxy'
import { DEFAULT_AGENT_MODELS } from '../src/main/agent-models'
import { DEFAULT_ENGINE_MODELS, NO_DEFAULT_ENGINE } from '../src/main/engine-models'
import { DEFAULT_PROVIDER_BASE_URL } from '../src/shared/provider-endpoint'
import {
  isDefaultResetValue,
  pageIsDeviated,
  resetDefaultsOf,
  sameResetValue,
  valueAtSetting
} from '../src/renderer/src/settings-reset-model'

const ROOT = process.env.ASTER_REPO_ROOT ?? path.join(__dirname, '..')
const read = (relative: string): string =>
  readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const dirs: string[] = []
const freshStore = (): { store: SettingsStore; file: string } => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-reset-'))
  dirs.push(dir)
  const file = path.join(dir, 'settings.json')
  return { store: new SettingsStore(file), file }
}
test.after(() => {
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // litter, not a result
    }
  }
})

const fakeEffects = (
  store: SettingsStore
): { effects: SettingsResetEffects; calls: Record<string, number> } => {
  const calls: Record<string, number> = {
    configure: 0,
    modelsChanged: 0,
    proxy: 0,
    linkMode: 0,
    broadcast: 0,
    menu: 0
  }
  const effects: SettingsResetEffects = {
    settings: () => store,
    agent: () => ({
      configure: async () => {
        calls.configure += 1
      }
    }),
    activityRuntime: () => ({
      modelsChanged: () => {
        calls.modelsChanged += 1
      }
    }),
    applyProxyToSessions: () => {
      calls.proxy += 1
    },
    refreshLinkMode: () => {
      calls.linkMode += 1
    },
    broadcast: () => {
      calls.broadcast += 1
    },
    appMenu: {
      install: () => {
        calls.menu += 1
      }
    }
  }
  return { effects, calls }
}

/** Moves every resettable key off its default, plus a key and several user lists that must survive. */
const deviateAll = (store: SettingsStore): void => {
  store.setAppearance({
    theme: 'dark',
    themeColor: 'mint',
    fontScale: 1.3,
    newTabUrl: 'https://new.example',
    homepageUrl: 'https://home.example',
    agentPanelOpen: false
  })
  store.setLanguage('en')
  store.setBehaviour({
    sessionLayout: 'split',
    openLinksInQuickLook: true,
    tidyTabTitles: true,
    tidyDownloadNames: true,
    warnBeforeQuit: false,
    cleanAfterMinutes: 180,
    newWindowTarget: 'tab',
    routes: [{ pattern: 'work.example', kind: 'external' }]
  })
  store.setProxy({
    mode: 'fixed',
    protocol: 'https',
    host: 'proxy.example',
    port: 8080,
    pacUrl: 'https://pac.example/proxy.pac',
    bypass: 'localhost, .internal',
    webRtcPolicy: 'disable_non_proxied_udp'
  })
  store.setProvider({
    baseUrl: 'https://gateway.example/v1',
    model: 'custom-model',
    protocol: 'anthropic-messages',
    supportsImages: true,
    apiKey: 'sk-keep-this-key'
  })
  store.setAgentModels({
    subagent: { engineId: 'claude', model: 'sonnet' },
    background: { engineId: 'codex', model: 'gpt-5' },
    translate: { engineId: 'claude', model: 'haiku' }
  })
  store.setSiteLearning(false)
  store.setSkillsSettings({ skillsMarketUrl: 'https://market.example/index.json', hiddenSelectionSites: ['a.example'] })
  store.patch({
    restoreSession: false,
    agentTabLimit: 7,
    engineModels: { claude: 'sonnet' },
    defaultEngine: 'claude'
  })
}

test('the resettable table names every preference key and no secret, list, probe or shortcut key', () => {
  const keys = SETTINGS_RESET_KEYS.map((entry) => entry.key)
  assert.equal(new Set(keys).size, keys.length, 'a key must appear once')
  const required = [
    'appearance.theme',
    'appearance.themeColor',
    'appearance.fontScale',
    'appearance.newTabUrl',
    'appearance.homepageUrl',
    'appearance.agentPanelOpen',
    'language',
    'restoreSession',
    'behaviour.sessionLayout',
    'behaviour.openLinksInQuickLook',
    'behaviour.tidyTabTitles',
    'behaviour.tidyDownloadNames',
    'behaviour.warnBeforeQuit',
    'behaviour.cleanAfterMinutes',
    'behaviour.newWindowTarget',
    'proxy.mode',
    'proxy.protocol',
    'proxy.host',
    'proxy.port',
    'proxy.pacUrl',
    'proxy.bypass',
    'proxy.webRtcPolicy',
    'provider.baseUrl',
    'provider.model',
    'provider.protocol',
    'provider.supportsImages',
    'agentModels.subagent',
    'agentModels.background',
    'agentModels.translate',
    'siteLearning',
    'engineModels',
    'defaultEngine',
    'agentTabLimit',
    'skillsMarketUrl'
  ]
  for (const key of required) assert.ok(keys.includes(key), `missing resettable key ${key}`)
  const forbidden = [
    'provider.apiKey',
    'behaviour.routes',
    'hiddenSelectionSites',
    'translateAutoSites',
    'translateNeverSites',
    'activityExcludedSites',
    'remoteAccess',
    'remoteProfileId',
    'remoteOwnProfileId',
    'remoteTunnel',
    'remoteHostname',
    'remoteAutoOffHours',
    'firstRunDone',
    'translate'
  ]
  for (const key of forbidden) assert.ok(!keys.includes(key), `${key} must never be reset by the table`)
  for (const spec of SETTINGS_RESET_KEYS) {
    assert.ok((spec.page as string) !== 'keys', 'shortcuts are reset on their own pane, not through settings.json')
  }
})

test('every default is read from the schema sources, not copied', () => {
  assert.equal(settingsResetDefault('appearance.theme'), APPEARANCE_DEFAULTS.theme)
  assert.equal(settingsResetDefault('appearance.themeColor'), APPEARANCE_DEFAULTS.themeColor)
  assert.equal(settingsResetDefault('appearance.fontScale'), APPEARANCE_DEFAULTS.fontScale)
  assert.equal(settingsResetDefault('appearance.newTabUrl'), APPEARANCE_DEFAULTS.newTabUrl)
  assert.equal(settingsResetDefault('appearance.homepageUrl'), APPEARANCE_DEFAULTS.homepageUrl)
  assert.equal(settingsResetDefault('appearance.agentPanelOpen'), APPEARANCE_DEFAULTS.agentPanelOpen)
  assert.equal(settingsResetDefault('language'), 'system')
  assert.equal(settingsResetDefault('restoreSession'), true)
  assert.equal(settingsResetDefault('agentTabLimit'), 20)
  assert.equal(settingsResetDefault('siteLearning'), true)
  assert.equal(settingsResetDefault('skillsMarketUrl'), '')
  assert.deepEqual(settingsResetDefault('behaviour.sessionLayout'), BEHAVIOUR_DEFAULTS.sessionLayout)
  assert.deepEqual(settingsResetDefault('behaviour.openLinksInQuickLook'), BEHAVIOUR_DEFAULTS.openLinksInQuickLook)
  assert.deepEqual(settingsResetDefault('behaviour.tidyTabTitles'), BEHAVIOUR_DEFAULTS.tidyTabTitles)
  assert.deepEqual(settingsResetDefault('behaviour.tidyDownloadNames'), BEHAVIOUR_DEFAULTS.tidyDownloadNames)
  assert.deepEqual(settingsResetDefault('behaviour.warnBeforeQuit'), BEHAVIOUR_DEFAULTS.warnBeforeQuit)
  assert.deepEqual(settingsResetDefault('behaviour.cleanAfterMinutes'), BEHAVIOUR_DEFAULTS.cleanAfterMinutes)
  assert.deepEqual(settingsResetDefault('behaviour.newWindowTarget'), BEHAVIOUR_DEFAULTS.newWindowTarget)
  assert.deepEqual(settingsResetDefault('proxy.mode'), PROXY_DEFAULTS.mode)
  assert.deepEqual(settingsResetDefault('proxy.protocol'), PROXY_DEFAULTS.protocol)
  assert.deepEqual(settingsResetDefault('proxy.host'), PROXY_DEFAULTS.host)
  assert.deepEqual(settingsResetDefault('proxy.port'), PROXY_DEFAULTS.port)
  assert.deepEqual(settingsResetDefault('proxy.pacUrl'), PROXY_DEFAULTS.pacUrl)
  assert.deepEqual(settingsResetDefault('proxy.bypass'), PROXY_DEFAULTS.bypass)
  assert.deepEqual(settingsResetDefault('proxy.webRtcPolicy'), PROXY_DEFAULTS.webRtcPolicy)
  assert.equal(settingsResetDefault('provider.baseUrl'), DEFAULT_PROVIDER_BASE_URL)
  assert.equal(settingsResetDefault('provider.model'), 'gpt-4.1-mini')
  assert.equal(settingsResetDefault('provider.protocol'), 'openai-chat')
  assert.equal(settingsResetDefault('provider.supportsImages'), false)
  assert.deepEqual(settingsResetDefault('agentModels.subagent'), DEFAULT_AGENT_MODELS.subagent)
  assert.deepEqual(settingsResetDefault('agentModels.background'), DEFAULT_AGENT_MODELS.background)
  assert.deepEqual(settingsResetDefault('agentModels.translate'), DEFAULT_AGENT_MODELS.translate)
  assert.deepEqual(settingsResetDefault('engineModels'), DEFAULT_ENGINE_MODELS)
  assert.equal(settingsResetDefault('defaultEngine'), NO_DEFAULT_ENGINE)

  const table = settingsResetTable()
  assert.equal(table.entries.length, SETTINGS_RESET_KEYS.length)
  assert.deepEqual(table.pages.general?.includes('language'), true)
  assert.deepEqual(table.pages.browsing?.includes('proxy.mode'), true)
  assert.deepEqual(table.pages.agent?.includes('provider.model'), true)
  assert.equal(table.pages.profiles, undefined)
  assert.equal(table.pages.privacy, undefined)
  assert.equal(table.pages.signins, undefined)
  assert.equal(table.pages.extensions, undefined)

  const source = read('src/main/settings-reset.ts')
  for (const literal of ['gpt-4.1-mini', 'aster://newtab', 'api.openai.com', 'lavender']) {
    assert.ok(!source.includes(literal), `settings-reset.ts must not copy the default ${literal}`)
  }
  const model = read('src/renderer/src/settings-reset-model.ts')
  assert.ok(!model.includes('gpt-4.1-mini') && !model.includes('aster://newtab'), 'the renderer must not copy defaults')
})

test('resetKey writes only that key to disk and leaves every other deviation alone', () => {
  const { store, file } = freshStore()
  deviateAll(store)
  const { effects, calls } = fakeEffects(store)
  const result = resetSettings(effects, { key: 'appearance.theme' })
  assert.ok(result !== null)
  assert.deepEqual(result.reset, ['appearance.theme'])
  assert.equal(result.appearance.theme, APPEARANCE_DEFAULTS.theme)
  assert.equal(result.appearance.themeColor, 'mint', 'sibling appearance keys stay deviated')
  assert.equal(store.getAppearance().fontScale, 1.3)
  assert.equal(store.get().provider.apiKey, 'sk-keep-this-key')
  assert.equal(store.get().behaviour.sessionLayout, 'split')
  assert.equal(calls.broadcast, 1)
  assert.equal(calls.menu, 0)
  const onDisk = JSON.parse(readFileSync(file, 'utf8')) as { appearance: { theme: string; themeColor: string } }
  assert.equal(onDisk.appearance.theme, APPEARANCE_DEFAULTS.theme)
  assert.equal(onDisk.appearance.themeColor, 'mint')
})

test('resetKey on provider fields never clears apiKey, and reports the side effects', async () => {
  const { store } = freshStore()
  deviateAll(store)
  const { effects, calls } = fakeEffects(store)
  const result = resetSettings(effects, { key: 'provider.model' })
  assert.ok(result !== null)
  assert.equal(result.settings.provider.model, 'gpt-4.1-mini')
  assert.equal(result.settings.provider.hasKey, true)
  assert.equal(store.get().provider.apiKey, 'sk-keep-this-key')
  assert.equal(store.get().provider.baseUrl, 'https://gateway.example/v1', 'other provider fields stay')
  assert.equal(calls.configure, 1)
  await Promise.resolve()
  assert.equal(calls.modelsChanged, 0)
})

test('resetPage general restores every general key and nothing from another page', () => {
  const { store } = freshStore()
  deviateAll(store)
  const { effects, calls } = fakeEffects(store)
  const result = resetSettings(effects, { page: 'general' })
  assert.ok(result !== null)
  assert.deepEqual(result.appearance, APPEARANCE_DEFAULTS)
  assert.equal(store.getLanguage(), 'system')
  assert.equal(store.get().restoreSession, true)
  assert.equal(calls.menu, 1)
  assert.equal(calls.broadcast, 1)
  assert.equal(calls.linkMode, 0, 'no browsing key changed')
  assert.equal(calls.proxy, 0)
  assert.equal(store.getBehaviour().openLinksInQuickLook, true, 'browsing keys stay deviated')
  assert.equal(store.get().provider.apiKey, 'sk-keep-this-key')
  assert.equal(store.get().provider.model, 'custom-model')
})

test('resetPage browsing restores behaviour and proxy preferences but keeps user routes', () => {
  const { store } = freshStore()
  deviateAll(store)
  const { effects, calls } = fakeEffects(store)
  const result = resetSettings(effects, { page: 'browsing' })
  assert.ok(result !== null)
  const behaviour = store.getBehaviour()
  assert.equal(behaviour.sessionLayout, BEHAVIOUR_DEFAULTS.sessionLayout)
  assert.equal(behaviour.openLinksInQuickLook, BEHAVIOUR_DEFAULTS.openLinksInQuickLook)
  assert.equal(behaviour.tidyTabTitles, BEHAVIOUR_DEFAULTS.tidyTabTitles)
  assert.equal(behaviour.tidyDownloadNames, BEHAVIOUR_DEFAULTS.tidyDownloadNames)
  assert.equal(behaviour.warnBeforeQuit, BEHAVIOUR_DEFAULTS.warnBeforeQuit)
  assert.equal(behaviour.cleanAfterMinutes, BEHAVIOUR_DEFAULTS.cleanAfterMinutes)
  assert.equal(behaviour.newWindowTarget, BEHAVIOUR_DEFAULTS.newWindowTarget)
  assert.deepEqual(behaviour.routes, [{ pattern: 'work.example', kind: 'external' }], 'user routes are not reset')
  assert.deepEqual(result.proxy, PROXY_DEFAULTS)
  assert.equal(calls.linkMode, 1)
  assert.equal(calls.proxy, 1)
  assert.equal(calls.configure, 0)
  assert.equal(store.getAppearance().theme, 'dark', 'general keys stay deviated')
})

test('resetPage agent restores provider/agent choices, keeps the key, and tells agent + activity runtime', async () => {
  const { store, file } = freshStore()
  deviateAll(store)
  const { effects, calls } = fakeEffects(store)
  const result = resetSettings(effects, { page: 'agent' })
  assert.ok(result !== null)
  const provider = store.get().provider
  assert.equal(provider.baseUrl, DEFAULT_PROVIDER_BASE_URL)
  assert.equal(provider.model, 'gpt-4.1-mini')
  assert.equal(provider.protocol, 'openai-chat')
  assert.equal(provider.supportsImages, false)
  assert.equal(provider.apiKey, 'sk-keep-this-key', 'a page reset must never erase the key')
  assert.deepEqual(store.getAgentModels(), DEFAULT_AGENT_MODELS)
  assert.equal(store.getSiteLearning(), true)
  assert.deepEqual(store.getEngineModels(), DEFAULT_ENGINE_MODELS)
  assert.equal(store.getDefaultEngine(), NO_DEFAULT_ENGINE)
  assert.equal(store.get().agentTabLimit, 20)
  assert.equal(result.settings.provider.hasKey, true)
  assert.equal(calls.configure, 1)
  assert.equal(calls.modelsChanged, 1)
  await Promise.resolve()
  const onDisk = JSON.parse(readFileSync(file, 'utf8')) as { provider: { apiKey: string } }
  assert.equal(onDisk.provider.apiKey, 'sk-keep-this-key')
})

test('resetPage schedule restores skillsMarketUrl only, and pages with no keys or bad selectors return null', () => {
  const { store } = freshStore()
  deviateAll(store)
  const { effects } = fakeEffects(store)
  const result = resetSettings(effects, { page: 'schedule' })
  assert.ok(result !== null)
  assert.deepEqual(result.reset, ['skillsMarketUrl'])
  assert.equal(store.getSkillsSettings().skillsMarketUrl, '')
  assert.deepEqual(store.getSkillsSettings().hiddenSelectionSites, ['a.example'], 'user site list is not reset')
  assert.equal(resetSettings(effects, { key: 'provider.apiKey' }), null)
  assert.equal(resetSettings(effects, { key: 'nope' }), null)
  assert.equal(resetSettings(effects, { page: 'privacy' }), null)
  assert.equal(resetSettings(effects, { page: 'signins' }), null)
  assert.equal(resetSettings(effects, { page: 'extensions' }), null)
  assert.equal(resetSettings(effects, { page: 'profiles' }), null)
  assert.equal(resetSettings(effects, {}), null)
  assert.equal(resetSettings({ ...effects, settings: () => null }, { page: 'general' }), null)
})

test('renderer comparison helpers: structural equality, dotted reads and page deviation', () => {
  assert.equal(sameResetValue({ a: [1, { b: true }] }, { a: [1, { b: true }] }), true)
  assert.equal(sameResetValue({ a: 1 }, { a: 1, b: 2 }), false)
  assert.equal(sameResetValue([1, 2], [2, 1]), false)
  assert.equal(valueAtSetting({ appearance: { theme: 'dark' } }, 'appearance.theme'), 'dark')
  assert.equal(valueAtSetting(null, 'appearance.theme'), undefined)
  const { store } = freshStore()
  const table = settingsResetTable()
  const defaults = resetDefaultsOf(table)
  assert.equal(isDefaultResetValue(defaults, 'appearance.theme', APPEARANCE_DEFAULTS.theme), true)
  assert.equal(isDefaultResetValue(defaults, 'appearance.theme', 'dark'), false)
  assert.equal(isDefaultResetValue(defaults, 'not.a.key', 'anything'), true)
  const clean = store.publicPath()
  assert.equal(pageIsDeviated(clean, table, 'general'), false)
  store.setAppearance({ theme: 'dark' })
  assert.equal(pageIsDeviated(store.publicPath(), table, 'general'), true)
  assert.equal(pageIsDeviated(store.publicPath(), table, 'agent'), false)
  assert.equal(pageIsDeviated(store.publicPath(), null, 'general'), false)
})

test('UI wiring: page button, per-row button, live region, styles and shortcut conflict notes exist', () => {
  const settings = read('src/renderer/src/settings.tsx')
  assert.match(settings, /<SettingsResetProvider value=\{resetContext\}>/)
  assert.match(settings, /className="ghost settings-reset-page"/)
  assert.match(settings, /t\('settings\.resetPage'\)/)
  assert.match(settings, /announce\('settings\.resetPageDone'\)/)
  assert.match(settings, /aria-live="polite"/)
  assert.match(settings, /disabled=\{headerResetNativeDisabled\}/)
  assert.match(settings, /aria-disabled=\{headerResetDisabled \? 'true' : undefined\}/)
  for (const pane of [
    'src/renderer/src/settings.tsx',
    'src/renderer/src/behaviour-settings.tsx',
    'src/renderer/src/proxy-settings.tsx',
    'src/renderer/src/provider-settings.tsx',
    'src/renderer/src/agent-models-settings.tsx',
    'src/renderer/src/agent-engines-settings.tsx'
  ]) {
    const source = read(pane)
    assert.ok(source.includes('ResetDefaultButton'), `${pane} must render the per-row reset button`)
    assert.ok(source.includes('resetKey('), `${pane} must reset through settings.resetKey`)
  }
  assert.ok(!read('src/renderer/src/provider-settings.tsx').includes("resetKey('provider.apiKey')"))

  const css = read('src/renderer/src/styles.css')
  const resetRule = /\.field-reset\s*\{([^}]*)\}/.exec(css)
  assert.ok(resetRule, 'missing .field-reset rule')
  assert.ok(!/(?:^|[;\s])height\s*:/.test(resetRule[1]), '.field-reset must not add a height rule')
  assert.match(css, /\.settings-pane-head-row\s*\{/)
  assert.match(css, /\.settings-live\s*\{/)
  assert.match(css, /\.key-collision\s*\{/)
  assert.match(css, /\.key-collision-hint\s*\{/)

  const keys = read('src/renderer/src/keybinding-settings.tsx')
  assert.match(keys, /t\('keys\.collisionHint'\)/)
  assert.match(keys, /t\('keys\.collisionRow', \{ key: clashKey, other: others \}\)/)
  assert.match(keys, /useKeyResetRegistration\(hasOverrides, resetAll\)/)
  assert.match(keys, /announce\('keys\.resetAllDone'\)/)
  assert.match(keys, /data-conflict=/)
  assert.match(keys, /aria-describedby=/)
  assert.match(keys, /role="note"/)

  const messages = read('src/renderer/src/messages.ts')
  for (const key of [
    'keys.resetAll',
    'keys.resetAllDone',
    'keys.collisionHint',
    'keys.collisionRow',
    'settings.resetPage',
    'settings.resetPageDone',
    'settings.resetItemDone'
  ]) {
    const occurrences = messages.split(`'${key}':`).length - 1
    assert.equal(occurrences, 2, `${key} must exist in both catalogs`)
  }
  const shared = read('src/shared/ipc.ts')
  assert.match(shared, /'aster:settings:resetTable'/)
  assert.match(shared, /'aster:settings:resetKey'/)
  assert.match(shared, /'aster:settings:resetPage'/)
  // A hand-edited colliding keybindings file must not stop the window opening: the binder falls back
  // to the table's own keys while Settings still reads the stored collisions for the C3 rows.
  const create = read('src/main/window/create.ts')
  assert.match(create, /deps\.registerShortcuts\(win, deps\.actions, \{\}, onActionKey\)/)
})

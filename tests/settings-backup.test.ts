/**
 * @kind regression
 *
 * Settings backup (#264): export / preview / apply / undo over the 34-key whitelist that reset also
 * uses. Everything here runs against a real SettingsStore in a temp directory - the same setters and
 * sanitizers the app uses - so the assertions are about stored values, not about a mock's opinion.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  SETTINGS_BACKUP_FORMAT,
  SETTINGS_BACKUP_KEY_COUNT,
  SETTINGS_BACKUP_LABELS,
  SETTINGS_BACKUP_MAX_BYTES,
  SETTINGS_BACKUP_UNDO_MS,
  SETTINGS_BACKUP_VERSION
} from '../src/shared/settings-backup'
import {
  SettingsBackupUndo,
  applySettingsBackupEntries,
  createSettingsBackupController,
  assertSettingsBackupKeys,
  buildSettingsBackup,
  buildSettingsBackupPreview,
  isSecretSettingsKey,
  parseSettingsBackup,
  sameSettingsValue,
  serializeSettingsBackup,
  settingsBackupKeys,
  settingsValueAt,
  validateSettingsBackupValue,
  type SettingsBackupEffects,
  type SettingsBackupIo,
  type SettingsBackupWrite
} from '../src/main/settings-backup'
import { SETTINGS_RESET_KEYS, type SettingsResetEffects } from '../src/main/settings-reset'
import { SettingsStore } from '../src/main/settings-store'
import type { Settings } from '../src/shared/types'

const ROOT = process.env.ASTER_REPO_ROOT ?? path.join(__dirname, '..')
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const dirs: string[] = []
const freshStore = (): SettingsStore => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-backup-'))
  dirs.push(dir)
  return new SettingsStore(path.join(dir, 'settings.json'))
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

const fakeEffects = (store: SettingsStore): { effects: SettingsBackupEffects; calls: Record<string, number> } => {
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

/** Moves every whitelisted key off its default, plus secret and out-of-scope data that must never travel. */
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
    protocol: 'socks5',
    host: 'proxy.example',
    port: 1080,
    pacUrl: '',
    bypass: 'localhost, .internal',
    webRtcPolicy: 'disable_non_proxied_udp'
  })
  store.setProvider({
    baseUrl: 'https://gateway.example/v1',
    apiKey: 'sk-live-secret',
    model: 'custom-model',
    protocol: 'anthropic-messages',
    supportsImages: true
  })
  store.setAgentModels({
    subagent: { engineId: 'codex', model: 'gpt-5-mini' },
    background: { engineId: 'claude', model: 'sonnet' },
    translate: { engineId: 'openai', model: 'gpt-4.1-mini' }
  })
  store.setSiteLearning(false)
  store.rememberEngine('codex', 'gpt-5')
  store.patch({ restoreSession: false, agentTabLimit: 42, hiddenSelectionSites: ['secret-site.example'] })
  store.setSkillsSettings({ skillsMarketUrl: 'https://market.example' })
}

const revertEntries = (changes: ReturnType<typeof buildSettingsBackupPreview>['changes']): SettingsBackupWrite[] =>
  changes.map((change) => ({ key: change.key, value: change.from }))

test('backup keys are the reset table: 34, unique, and never a secret', () => {
  const keys = settingsBackupKeys()
  assert.equal(keys.length, SETTINGS_BACKUP_KEY_COUNT)
  assert.equal(new Set(keys).size, SETTINGS_BACKUP_KEY_COUNT)
  assert.deepEqual(keys, SETTINGS_RESET_KEYS.map((spec) => spec.key))
  assert.ok(keys.includes('provider.baseUrl'))
  assert.ok(!keys.includes('provider.apiKey'))
  assert.ok(keys.every((key) => !isSecretSettingsKey(key)))
  assert.doesNotThrow(() => assertSettingsBackupKeys(keys))
  // Every whitelisted key has a readable label in both languages.
  assert.deepEqual(Object.keys(SETTINGS_BACKUP_LABELS).sort(), [...keys].sort())
  for (const key of keys) {
    assert.ok(SETTINGS_BACKUP_LABELS[key]!.zh.length > 0, `${key} has no Chinese label`)
    assert.ok(SETTINGS_BACKUP_LABELS[key]!.en.length > 0, `${key} has no English label`)
  }
})

test('the export assertion fails closed: wrong count, duplicates and a secret are refused', () => {
  const keys = settingsBackupKeys()
  assert.throws(() => assertSettingsBackupKeys(keys.slice(0, 33)), /expected 34/)
  assert.throws(() => assertSettingsBackupKeys([...keys.slice(0, 33), keys[0]!]), /duplicate/)
  assert.throws(() => assertSettingsBackupKeys([...keys.slice(0, 33), 'provider.apiKey']), /secret/)
  for (const key of ['provider.apiKey', 'search.apiKey', 'proxy.password', 'remote.token', 'x.credentials']) {
    assert.equal(isSecretSettingsKey(key), true, `${key} should read as secret`)
  }
  for (const key of keys) assert.equal(isSecretSettingsKey(key), false, `${key} must not read as secret`)
})

test('export writes the current stored values (not defaults), 34 flat keys, no secret anywhere', () => {
  const store = freshStore()
  deviateAll(store)
  const at = new Date('2026-12-20T08:00:00.000Z')
  const file = buildSettingsBackup(store.get(), at)
  assert.equal(file.format, SETTINGS_BACKUP_FORMAT)
  assert.equal(file.version, SETTINGS_BACKUP_VERSION)
  assert.equal(file.exportedAt, '2026-12-20T08:00:00.000Z')
  assert.deepEqual(Object.keys(file.settings).sort(), [...settingsBackupKeys()].sort())
  assert.equal(file.settings['appearance.theme'], 'dark')
  assert.equal(file.settings['appearance.fontScale'], 1.3)
  assert.equal(file.settings.language, 'en')
  assert.equal(file.settings['proxy.host'], 'proxy.example')
  assert.equal(file.settings['proxy.webRtcPolicy'], 'disable_non_proxied_udp')
  assert.equal(file.settings['provider.model'], 'custom-model')
  assert.equal(file.settings['provider.supportsImages'], true)
  assert.deepEqual(file.settings['agentModels.subagent'], { engineId: 'codex', model: 'gpt-5-mini' })
  assert.equal(file.settings.agentTabLimit, 42)

  const text = serializeSettingsBackup(store.get(), at)
  assert.ok(text.endsWith('\n'))
  assert.ok(!text.includes('sk-live-secret'), 'the API key leaked into the exported text')
  assert.ok(!text.includes('apiKey'), 'an apiKey field leaked into the exported text')
  assert.ok(!text.includes('secret-site.example'), 'a user list leaked into the exported text')
  assert.ok(!text.includes('work.example'), 'behaviour routes leaked into the exported text')
  assert.ok(text.includes('https://market.example'), 'skillsMarketUrl is whitelisted and travels with the file')

  // A settings object missing a whitelisted value cannot be exported.
  const partial = store.get()
  delete (partial as unknown as Record<string, unknown>).skillsMarketUrl
  assert.throws(() => buildSettingsBackup(partial, at), /no stored value/)
})

test('a fresh export round-trips through parse and previews as 34 unchanged, nothing to apply', () => {
  const store = freshStore()
  deviateAll(store)
  const text = serializeSettingsBackup(store.get())
  const parsed = parseSettingsBackup(text)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const preview = buildSettingsBackupPreview(store.get(), parsed.settings)
  assert.deepEqual(preview.changes, [])
  assert.deepEqual(preview.skipped, [])
  assert.equal(preview.unchanged, SETTINGS_BACKUP_KEY_COUNT)
})

test('whole-file validation names every refusal: too large, not JSON, wrong format, version, settings', () => {
  const store = freshStore()
  const good = buildSettingsBackup(store.get())
  const json = JSON.stringify(good)

  const tooLarge = parseSettingsBackup('x', SETTINGS_BACKUP_MAX_BYTES + 1)
  assert.deepEqual(tooLarge, { ok: false, error: 'too-large' })
  assert.deepEqual(parseSettingsBackup('{oops'), { ok: false, error: 'not-json' })
  assert.deepEqual(parseSettingsBackup('[]'), { ok: false, error: 'not-aster-settings' })
  assert.deepEqual(parseSettingsBackup(JSON.stringify({ ...good, format: 'other-app' })), {
    ok: false,
    error: 'not-aster-settings'
  })
  assert.deepEqual(parseSettingsBackup(JSON.stringify({ ...good, version: 2 })), {
    ok: false,
    error: 'unsupported-version'
  })
  assert.deepEqual(parseSettingsBackup(JSON.stringify({ ...good, version: 0 })), {
    ok: false,
    error: 'unsupported-version'
  })
  assert.deepEqual(parseSettingsBackup(JSON.stringify({ ...good, settings: [] })), {
    ok: false,
    error: 'missing-settings'
  })
  assert.deepEqual(parseSettingsBackup(JSON.stringify({ ...good, settings: null })), {
    ok: false,
    error: 'missing-settings'
  })
  // A UTF-8 BOM (what some editors write) is tolerated.
  const bom = parseSettingsBackup(`\uFEFF${json}`)
  assert.equal(bom.ok, true)
})

test('per-key validation separates type mismatches from unusable values', () => {
  const valid: Array<[string, unknown]> = [
    ['appearance.theme', 'system'],
    ['appearance.themeColor', 'lavender'],
    ['appearance.fontScale', 1.1],
    ['appearance.newTabUrl', '  https://new.example  '],
    ['appearance.homepageUrl', ''],
    ['appearance.agentPanelOpen', false],
    ['language', 'en'],
    ['restoreSession', true],
    ['behaviour.sessionLayout', 'split'],
    ['behaviour.openLinksInQuickLook', true],
    ['behaviour.tidyTabTitles', true],
    ['behaviour.tidyDownloadNames', true],
    ['behaviour.warnBeforeQuit', false],
    ['behaviour.cleanAfterMinutes', 90],
    ['behaviour.newWindowTarget', 'tab'],
    ['proxy.mode', 'pac'],
    ['proxy.protocol', 'socks4'],
    ['proxy.host', 'proxy.example'],
    ['proxy.port', 8080],
    ['proxy.pacUrl', 'https://pac.example/p.pac'],
    ['proxy.bypass', 'localhost'],
    ['proxy.webRtcPolicy', 'default_public_interface_only'],
    ['provider.baseUrl', 'https://gateway.example'],
    ['provider.model', 'model-x'],
    ['provider.protocol', 'anthropic-messages'],
    ['provider.supportsImages', true],
    ['agentModels.subagent', { engineId: 'codex', model: 'gpt-5' }],
    ['agentModels.background', { engineId: '', model: '' }],
    ['agentModels.translate', {}],
    ['siteLearning', false],
    ['engineModels', { codex: 'gpt-5' }],
    ['defaultEngine', 'codex'],
    ['agentTabLimit', 20],
    ['skillsMarketUrl', 'https://market.example']
  ]
  for (const [key, value] of valid) {
    const checked = validateSettingsBackupValue(key, value)
    assert.equal(checked.ok, true, `${key} should accept ${JSON.stringify(value)}`)
  }
  const bad: Array<[string, unknown, string]> = [
    ['appearance.theme', 'neon', 'invalid-value'],
    ['appearance.theme', 1, 'type-mismatch'],
    ['appearance.themeColor', 'purple', 'invalid-value'],
    ['appearance.fontScale', '1.2', 'type-mismatch'],
    ['appearance.fontScale', Number.NaN, 'invalid-value'],
    ['appearance.newTabUrl', 42, 'type-mismatch'],
    ['appearance.newTabUrl', 'https://x.example/\n', 'invalid-value'],
    ['appearance.agentPanelOpen', 'yes', 'type-mismatch'],
    ['language', 'fr', 'invalid-value'],
    ['behaviour.sessionLayout', 'tabs', 'invalid-value'],
    ['behaviour.cleanAfterMinutes', Number.POSITIVE_INFINITY, 'invalid-value'],
    ['proxy.mode', 'fly', 'invalid-value'],
    ['proxy.protocol', 'ftp', 'invalid-value'],
    ['proxy.webRtcPolicy', 'whatever', 'invalid-value'],
    ['provider.protocol', 'grpc', 'invalid-value'],
    ['agentModels.subagent', 'gpt-5', 'type-mismatch'],
    ['agentModels.subagent', { engineId: 1, model: 'x' }, 'type-mismatch'],
    ['engineModels', ['codex'], 'type-mismatch'],
    ['engineModels', { codex: 5 }, 'type-mismatch'],
    ['agentTabLimit', 2.5, 'invalid-value'],
    ['agentTabLimit', 0, 'invalid-value'],
    ['skillsMarketUrl', 'ftp://market.example', 'invalid-value'],
    ['skillsMarketUrl', 'not a url', 'invalid-value'],
    ['provider.apiKey', 'sk-x', 'unknown-key']
  ]
  for (const [key, value, reason] of bad) {
    assert.deepEqual(validateSettingsBackupValue(key, value), { ok: false, reason }, `${key} should refuse ${String(value)}`)
  }
})

test('preview: secrets, unknown keys and bad values are skipped; valid changes plus collateral clears are listed', () => {
  const store = freshStore()
  store.setProxy({
    mode: 'fixed',
    protocol: 'http',
    host: 'proxy.example',
    port: 8080,
    pacUrl: '',
    bypass: '',
    webRtcPolicy: 'default'
  })
  const before = store.get()
  const incoming: Record<string, unknown> = {
    'provider.apiKey': 'sk-evil',
    'appearance.fontScale': 1.2,
    language: 'en',
    'proxy.mode': 'direct',
    'proxy.host': 'should-be-cleared.example',
    'appearance.theme': 'neon',
    'proxy.port': '8080',
    bookmarks: [{ url: 'https://example.com' }],
    'behaviour.tidyTabTitles': true,
    'nonsense.key': 1
  }
  const preview = buildSettingsBackupPreview(before, incoming)
  const keys = preview.changes.map((change) => change.key)
  assert.deepEqual(
    keys.sort(),
    ['appearance.fontScale', 'behaviour.tidyTabTitles', 'language', 'proxy.host', 'proxy.mode', 'proxy.port'].sort()
  )
  assert.ok(!keys.includes('provider.apiKey'))
  const host = preview.changes.find((change) => change.key === 'proxy.host')!
  assert.equal(host.from, 'proxy.example')
  assert.equal(host.to, '', 'a mode switch clears the host the new mode cannot use')
  assert.equal(preview.changes.find((change) => change.key === 'proxy.port')!.to, 0)
  assert.equal(preview.changes.find((change) => change.key === 'behaviour.tidyTabTitles')!.to, true)
  assert.equal(preview.changes.find((change) => change.key === 'proxy.mode')!.to, 'direct')
  assert.equal(preview.changes.find((change) => change.key === 'language')!.label, 'Language')

  const skipped = new Map(preview.skipped.map((entry) => [entry.key, entry.reason]))
  assert.equal(skipped.get('provider.apiKey'), 'secret')
  assert.equal(skipped.get('appearance.theme'), 'invalid-value')
  assert.equal(skipped.get('proxy.port'), 'type-mismatch')
  assert.equal(skipped.get('bookmarks'), 'unknown-key')
  assert.equal(skipped.get('nonsense.key'), 'unknown-key')
  assert.equal(preview.unchanged, 0, 'every valid key in this file either changes or is cleared by its mode switch')
})

test('apply writes through the store, preserves the API key and user lists, and tells every listener', () => {
  const store = freshStore()
  store.setProvider({
    baseUrl: 'https://old.example/v1',
    apiKey: 'sk-live-secret',
    model: 'old-model',
    protocol: 'openai-chat',
    supportsImages: false
  })
  store.patch({ hiddenSelectionSites: ['keep-me.example'], restoreSession: true })
  const incoming = buildSettingsBackup(store.get()).settings
  incoming['appearance.theme'] = 'dark'
  incoming.language = 'en'
  incoming['behaviour.openLinksInQuickLook'] = true
  incoming['proxy.mode'] = 'fixed'
  incoming['proxy.host'] = 'proxy.example'
  incoming['proxy.port'] = 8080
  incoming['provider.baseUrl'] = 'https://gateway.example'
  incoming['provider.model'] = 'custom-model'
  incoming['provider.apiKey'] = 'sk-evil'
  incoming['siteLearning'] = false
  incoming['agentModels.subagent'] = { engineId: 'codex', model: 'gpt-5-mini' }
  incoming['defaultEngine'] = 'codex'
  incoming['engineModels'] = { codex: 'gpt-5' }
  incoming['agentTabLimit'] = 42

  const { effects, calls } = fakeEffects(store)
  const preview = buildSettingsBackupPreview(store.get(), incoming)
  assert.ok(!preview.changes.some((change) => change.key === 'provider.apiKey'))
  assert.equal(preview.skipped.find((entry) => entry.key === 'provider.apiKey')?.reason, 'secret')
  const entries = preview.changes.map((change) => ({ key: change.key, value: change.to }))
  const before = store.get()
  const snapshot = entries.map((entry) => ({ key: entry.key, value: settingsValueAt(store.get(), entry.key) }))

  assert.equal(applySettingsBackupEntries(effects, entries), true)
  const after = store.get()
  assert.equal(after.appearance.theme, 'dark')
  assert.equal(after.language, 'en')
  assert.equal(after.behaviour.openLinksInQuickLook, true)
  assert.equal(after.proxy.mode, 'fixed')
  assert.equal(after.proxy.host, 'proxy.example')
  assert.equal(after.provider.baseUrl.endsWith('/v1'), true)
  assert.equal(after.provider.model, 'custom-model')
  assert.equal(after.provider.apiKey, 'sk-live-secret', 'the stored API key must survive an import')
  assert.equal(after.siteLearning, false)
  assert.deepEqual(after.agentModels.subagent, { engineId: 'codex', model: 'gpt-5-mini' })
  assert.equal(after.defaultEngine, 'codex')
  assert.deepEqual(after.engineModels, { codex: 'gpt-5' })
  assert.equal(after.agentTabLimit, 42)
  assert.deepEqual(after.hiddenSelectionSites, ['keep-me.example'], 'user lists outside the whitelist must survive')
  assert.equal(after.restoreSession, true)

  assert.equal(calls.linkMode, 1)
  assert.equal(calls.proxy, 1)
  assert.equal(calls.configure, 1)
  assert.equal(calls.modelsChanged, 1)
  assert.equal(calls.broadcast, 1)
  assert.equal(calls.menu, 1)

  // Undo restores every changed key, and the API key / lists are still untouched.
  assert.equal(applySettingsBackupEntries(effects, snapshot), true)
  const undone = store.get()
  assert.deepEqual(undone.provider, before.provider)
  assert.deepEqual(undone.appearance, before.appearance)
  assert.deepEqual(undone.behaviour, before.behaviour)
  assert.deepEqual(undone.proxy, before.proxy)
  assert.deepEqual(undone.agentModels, before.agentModels)
  assert.equal(undone.language, before.language)
  assert.equal(undone.siteLearning, before.siteLearning)
  assert.deepEqual(undone.hiddenSelectionSites, ['keep-me.example'])
})

test('a whole-file round trip applies nothing it should not: user data in the store survives every key', () => {
  const store = freshStore()
  deviateAll(store)
  const before = store.get()
  const text = serializeSettingsBackup(before)
  const parsed = parseSettingsBackup(text)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const preview = buildSettingsBackupPreview(store.get(), parsed.settings)
  assert.equal(preview.changes.length, 0)
  // And a file built from defaults, applied to the deviated store, puts every key back to default.
  const clean = freshStore()
  const defaults = buildSettingsBackup(clean.get()).settings
  const restore = buildSettingsBackupPreview(store.get(), defaults)
  assert.equal(restore.changes.length, SETTINGS_BACKUP_KEY_COUNT - 1, 'proxy.pacUrl was already at its default')
  const { effects } = fakeEffects(store)
  assert.equal(
    applySettingsBackupEntries(
      effects,
      restore.changes.map((change) => ({ key: change.key, value: change.to }))
    ),
    true
  )
  const after = store.get()
  assert.equal(sameSettingsValue(settingsValueAt(after, 'appearance.theme'), settingsValueAt(clean.get(), 'appearance.theme')), true)
  assert.equal(after.language, clean.get().language)
  assert.equal(after.provider.apiKey, 'sk-live-secret', 'defaults never carry a key, so the key stays')
  assert.deepEqual(after.behaviour.routes, before.behaviour.routes, 'routes are not in the whitelist')
  assert.deepEqual(after.hiddenSelectionSites, ['secret-site.example'])
})

test('the undo snapshot is single-level, cloned, and expires after its window', async () => {
  assert.equal(SETTINGS_BACKUP_UNDO_MS, 10_000)
  const undo = new SettingsBackupUndo(10_000)
  assert.equal(undo.take(), null)
  const entries: SettingsBackupWrite[] = [{ key: 'language', value: 'en' }]
  undo.keep(entries)
  entries[0]!.value = 'mutated' // the snapshot keeps its own copy
  const first = undo.take()
  assert.deepEqual(first, [{ key: 'language', value: 'en' }])
  assert.equal(undo.take(), null, 'one import offers one undo')

  undo.keep([{ key: 'language', value: 'zh-CN' }])
  undo.keep([{ key: 'language', value: 'system' }])
  assert.deepEqual(undo.take(), [{ key: 'language', value: 'system' }], 'a second import replaces the first snapshot')

  const short = new SettingsBackupUndo(25)
  short.keep([{ key: 'language', value: 'en' }])
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(short.take(), null, 'the snapshot expires after its window')
  assert.equal(typeof structuredClone({ key: 'language', value: null }), 'object')
})

test('controller: export and preview outcomes map cleanly and a missing store refuses every door', async () => {
  const store = freshStore()
  const { effects } = fakeEffects(store)
  let savedName = ''
  let savedText = ''
  let savedLanguage = ''
  let saveOutcome: 'saved' | 'cancelled' | 'failed' = 'cancelled'
  let openOutcome:
    | { status: 'text'; text: string; size: number }
    | { status: 'cancelled' }
    | { status: 'failed' } = { status: 'cancelled' }
  const io: SettingsBackupIo = {
    now: () => new Date('2026-12-20T08:00:00.000Z'),
    async saveText(text, suggestedName, language) {
      savedText = text
      savedName = suggestedName
      savedLanguage = language
      return { status: saveOutcome }
    },
    async openText() {
      return openOutcome
    }
  }
  const controller = createSettingsBackupController(effects, io)

  assert.deepEqual(await controller.exportNow(), { status: 'cancelled' })
  saveOutcome = 'failed'
  assert.deepEqual(await controller.exportNow(), { status: 'error', error: 'write-failed' })
  saveOutcome = 'saved'
  assert.deepEqual(await controller.exportNow(), { status: 'exported', count: SETTINGS_BACKUP_KEY_COUNT })
  assert.equal(savedName, 'aster-settings-2026-12-20.json')
  assert.equal(savedLanguage, 'system')
  const parsed = parseSettingsBackup(savedText)
  assert.equal(parsed.ok, true)
  if (parsed.ok) assert.equal(Object.keys(parsed.settings).length, SETTINGS_BACKUP_KEY_COUNT)
  assert.ok(!savedText.includes('apiKey'))

  const none = createSettingsBackupController({ ...effects, settings: () => null }, io)
  assert.deepEqual(await none.exportNow(), { status: 'error', error: 'no-store' })
  assert.deepEqual(await none.previewNow(), { status: 'error', error: 'no-store' })
  assert.deepEqual(none.applyNow(), { status: 'error', error: 'nothing-to-import' })
  assert.deepEqual(none.undoNow(), { status: 'error', error: 'nothing-to-undo' })

  openOutcome = { status: 'cancelled' }
  assert.deepEqual(await controller.previewNow(), { status: 'cancelled' })
  openOutcome = { status: 'failed' }
  assert.deepEqual(await controller.previewNow(), { status: 'error', error: 'read-failed' })
  openOutcome = { status: 'text', text: '', size: SETTINGS_BACKUP_MAX_BYTES + 1 }
  assert.deepEqual(await controller.previewNow(), { status: 'error', error: 'too-large' })
  openOutcome = { status: 'text', text: '{', size: 1 }
  assert.deepEqual(await controller.previewNow(), { status: 'error', error: 'not-json' })
  openOutcome = {
    status: 'text',
    text: JSON.stringify({ format: SETTINGS_BACKUP_FORMAT, version: 9, settings: {} }),
    size: 40
  }
  assert.deepEqual(await controller.previewNow(), { status: 'error', error: 'unsupported-version' })
  assert.deepEqual(controller.applyNow(), { status: 'error', error: 'nothing-to-import' })
})

test('controller: preview -> apply commits only the previewed plan, keeps the key, and undo restores it all', async () => {
  const store = freshStore()
  store.setProvider({
    baseUrl: 'https://old.example/v1',
    apiKey: 'sk-live-secret',
    model: 'm',
    protocol: 'openai-chat',
    supportsImages: false
  })
  store.setProxy({
    mode: 'fixed',
    protocol: 'http',
    host: 'proxy.example',
    port: 8080,
    pacUrl: '',
    bypass: '',
    webRtcPolicy: 'default'
  })
  const { effects, calls } = fakeEffects(store)
  const incoming = buildSettingsBackup(store.get()).settings
  incoming.language = 'en'
  incoming['proxy.mode'] = 'direct'
  incoming['provider.apiKey'] = 'sk-evil'
  incoming['provider.baseUrl'] = 'https://new.example'
  incoming['appearance.theme'] = 'dark'
  const text = JSON.stringify({
    format: SETTINGS_BACKUP_FORMAT,
    version: SETTINGS_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    settings: incoming
  })
  const io: SettingsBackupIo = {
    async saveText() {
      return { status: 'cancelled' }
    },
    async openText() {
      return { status: 'text', text, size: Buffer.byteLength(text, 'utf8') }
    }
  }
  const controller = createSettingsBackupController(effects, io)
  const before = store.get()
  const ready = await controller.previewNow()
  assert.equal(ready.status, 'ready')
  if (ready.status !== 'ready') return
  assert.ok(ready.preview.changes.some((change) => change.key === 'language'))
  assert.ok(ready.preview.changes.some((change) => change.key === 'proxy.host' && change.to === ''))
  assert.ok(ready.preview.skipped.some((entry) => entry.key === 'provider.apiKey' && entry.reason === 'secret'))

  assert.deepEqual(controller.applyNow(), { status: 'applied', applied: ready.preview.changes.length })
  const after = store.get()
  assert.equal(after.language, 'en')
  assert.equal(after.proxy.mode, 'direct')
  assert.equal(after.proxy.host, '')
  assert.equal(after.appearance.theme, 'dark')
  assert.equal(after.provider.apiKey, 'sk-live-secret')
  assert.ok(after.provider.baseUrl.endsWith('/v1'))
  assert.equal(calls.broadcast, 1)
  assert.deepEqual(controller.applyNow(), { status: 'error', error: 'nothing-to-import' })

  assert.deepEqual(controller.undoNow(), { status: 'undone', restored: ready.preview.changes.length })
  const undone = store.get()
  assert.equal(undone.language, before.language)
  assert.equal(undone.proxy.mode, 'fixed')
  assert.equal(undone.proxy.host, 'proxy.example')
  assert.equal(undone.proxy.port, 8080)
  assert.equal(undone.appearance.theme, before.appearance.theme)
  assert.equal(undone.provider.apiKey, 'sk-live-secret')
  assert.deepEqual(controller.undoNow(), { status: 'error', error: 'nothing-to-undo' })
})

test('controller: a later preview replaces or cancels the earlier plan; an unchanged file applies zero', async () => {
  const store = freshStore()
  const { effects } = fakeEffects(store)
  let mode: 'change' | 'cancel' | 'same' = 'change'
  const io: SettingsBackupIo = {
    async saveText() {
      return { status: 'cancelled' }
    },
    async openText() {
      if (mode === 'cancel') return { status: 'cancelled' }
      const settings =
        mode === 'same' ? buildSettingsBackup(store.get()).settings : { language: 'en', 'appearance.theme': 'dark' }
      const text = JSON.stringify({ format: SETTINGS_BACKUP_FORMAT, version: SETTINGS_BACKUP_VERSION, settings })
      return { status: 'text', text, size: Buffer.byteLength(text, 'utf8') }
    }
  }
  const controller = createSettingsBackupController(effects, io)
  const first = await controller.previewNow()
  assert.equal(first.status, 'ready')
  mode = 'cancel'
  assert.deepEqual(await controller.previewNow(), { status: 'cancelled' })
  assert.deepEqual(
    controller.applyNow(),
    { status: 'error', error: 'nothing-to-import' },
    'a cancelled preview drops the earlier plan'
  )

  mode = 'same'
  const same = await controller.previewNow()
  assert.equal(same.status, 'ready')
  if (same.status !== 'ready') return
  assert.equal(same.preview.changes.length, 0)
  assert.deepEqual(controller.applyNow(), { status: 'applied', applied: 0 })
  assert.deepEqual(controller.undoNow(), { status: 'error', error: 'nothing-to-undo' })

  mode = 'change'
  const second = await controller.previewNow()
  assert.equal(second.status, 'ready')
  if (second.status !== 'ready') return
  assert.equal(second.preview.changes.length, 2)
  assert.deepEqual(controller.applyNow(), { status: 'applied', applied: 2 })
  assert.deepEqual(controller.undoNow(), { status: 'undone', restored: 2 })
})

test('renderer wiring: card mounted last on General, channels wired on both sides, settings events repaint', () => {
  const settings = read('src/renderer/src/settings.tsx')
  const generalStart = settings.indexOf("id: 'general'")
  const generalEnd = settings.indexOf("id: 'browsing'", generalStart)
  const general = settings.slice(generalStart, generalEnd)
  assert.ok(general.includes('<SettingsCard><ImportSettings /></SettingsCard>'))
  assert.ok(general.includes('<SettingsCard><SettingsBackup /></SettingsCard>'))
  assert.ok(
    general.indexOf('<SettingsCard><SettingsBackup /></SettingsCard>') >
      general.indexOf('<SettingsCard><ImportSettings /></SettingsCard>'),
    'the backup card sits after the import-from-browser card'
  )

  const preload = read('src/preload/index.ts')
  const bridge = read('src/renderer/src/bridge.ts')
  for (const channel of ['export', 'preview', 'apply', 'undo']) {
    assert.ok(preload.includes(`ipcRenderer.invoke('aster:settings-backup:${channel}')`), `preload misses ${channel}`)
    assert.ok(bridge.includes(`${channel}: () => Promise<SettingsBackup`), `bridge misses ${channel}`)
  }
  // apply/undo take no arguments: the renderer cannot name a value to write.
  assert.ok(preload.includes("apply: () => ipcRenderer.invoke('aster:settings-backup:apply')"))
  assert.ok(preload.includes("undo: () => ipcRenderer.invoke('aster:settings-backup:undo')"))

  const mainIpc = read('src/main/ipc/settings-backup.ts')
  for (const channel of ['export', 'preview', 'apply', 'undo']) {
    assert.ok(mainIpc.includes(`handleIpc('aster:settings-backup:${channel}', ['shell']`), `main misses ${channel}`)
  }
  const assembly = read('src/main/ipc/assembly/settings-profiles.ts')
  assert.ok(assembly.includes('registerSettingsBackupIpc(settingsEffects)'))

  // A settings broadcast this window did not originate still repaints theme and scale (import / undo).
  const app = read('src/renderer/src/App.tsx')
  const handler = app.slice(app.indexOf("else if (event.type === 'settings')"))
  assert.match(handler.slice(0, 500), /applyAppearance\(event\.settings\.appearance, document\.documentElement, window\.matchMedia/)
})

test('preview scrim: the press prevents the focus default before closing and focus returns to the import button', () => {
  // Pressing the non-focusable scrim runs the browser's default focus change after the handler; without
  // preventDefault it moves focus to <body> right after the effect handed it back to the import button.
  // A synthetic mousedown does not run that default, so the source is pinned here and the real window
  // carries the behavioural reading.
  const card = read('src/renderer/src/settings-backup.tsx')
  assert.match(
    card,
    /onMouseDown=\{\(event\) => \{[\s\S]{0,520}event\.preventDefault\(\)\s+closePreview\(\)/,
    'the preview scrim press no longer prevents the default focus change before closing, so focus lands on <body>'
  )
  assert.match(
    card,
    /onMouseDown=\{\(event\) => \{[\s\S]{0,120}event\.target !== event\.currentTarget/,
    'the preview scrim handler no longer checks the press is on the overlay itself'
  )
  assert.match(
    card,
    /if \(previewOpenRef\.current\) \{[\s\S]{0,140}importRef\.current\?\.focus\(\)/,
    'closing the preview no longer hands focus back to the import button'
  )
})

test('card styles: specificity beats .dialog p, backgrounds stay opaque, no counted height rule', () => {
  const css = read('src/renderer/src/styles.css')
  const marker = '/* Settings backup (#264)'
  const start = css.indexOf(marker)
  assert.ok(start >= 0, 'the settings backup styles block is missing')
  const end = css.indexOf('.settings-backup-skipped span { color: var(--ink-muted); }', start)
  assert.ok(end > start)
  const block = css.slice(start, end + '.settings-backup-skipped span { color: var(--ink-muted); }'.length)
  assert.match(block, /\.settings-backup \.chat-error \{ margin: 0; \}/, 'the error line needs the .settings-backup prefix to beat .dialog p')
  assert.match(block, /\.settings-backup \.settings-backup-note \{[^}]*background: var\(--surface-secondary\);/)
  assert.match(block, /\.settings-backup-changes li \{[^}]*background: var\(--surface-secondary\);/)
  assert.match(block, /\.settings-backup-dialog \{ width: min\(560px, 100%\); \}/)
  assert.ok(!/(?:^|[;\s])height\s*:/.test(block), 'the backup block must not add a counted height declaration')
})

test('apply refuses a missing store; the preview of empty changes lists no undo', () => {
  const effects: SettingsBackupEffects = {
    settings: () => null,
    agent: () => null,
    activityRuntime: () => null,
    applyProxyToSessions: () => undefined,
    refreshLinkMode: () => undefined,
    broadcast: () => undefined,
    appMenu: { install: () => undefined }
  }
  assert.equal(applySettingsBackupEntries(effects, [{ key: 'language', value: 'en' }]), false)
})

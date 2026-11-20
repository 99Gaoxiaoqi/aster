/**
 * @kind regression
 *
 * Two properties matter here, and only one of them is about repairs.
 *
 * 1. **Nothing a later save would write is dropped.** `provider.apiKey` is stored in the settings
 *    file. A schema that forgot it would not lose one value - the next save would erase the user's
 *    key and the app would present itself as unconfigured. The fixture below is typed `Settings`, so
 *    the compiler refuses to build it while a field is missing, and the assertion fails if the schema
 *    drops a field the fixture carries. One guard on each side because a schema's failure is silent.
 *
 * 2. **This build's unknown keys do not survive.** The old merge (`{ ...DEFAULTS, ...parsed }`) kept
 *    them, and a key kept is a key written back - last version's assumption outliving this one.
 *
 * The repair tests compare against the existing sanitizers rather than restating their bounds: if
 * `sanitizeAppearance` ever changes its mind about 0.8-1.4, the assertion on the schema's output
 * fails, which is the point of the schema delegating to it instead of copying it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { SETTINGS_SCHEMA, readSettings } from '../src/main/settings-schema'
import { defaultsOf, reportIsQuiet } from '../src/main/store-schema'
import { APPEARANCE_DEFAULTS, BEHAVIOUR_DEFAULTS, sanitizeAppearance } from '../src/main/settings-store'
import { PROXY_DEFAULTS, sanitizeProxy } from '../src/main/proxy'
import type { Settings } from '../src/shared/types'

/** Typed `Settings` on purpose: a new field on the interface makes this stop compiling. */
const COMPLETE: Settings = {
  provider: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-live-abcdef',
    model: 'gpt-4.1-mini',
    protocol: 'openai-chat'
  },
  language: 'zh-CN',
  restoreSession: false,
  firstRunDone: true,
  agentTabLimit: 12,
  appearance: {
    theme: 'dark',
    fontScale: 1.2,
    newTabUrl: 'https://example.com/new',
    homepageUrl: 'https://example.com/',
    agentPanelOpen: true
  },
  behaviour: {
    sessionLayout: 'split',
    tidyTabTitles: true,
    tidyDownloadNames: false,
    cleanAfterMinutes: 30,
    routes: [{ pattern: 'mail.example', kind: 'external' as const }]
  },
  proxy: {
    mode: 'fixed',
    host: '127.0.0.1',
    port: 8080,
    pacUrl: '',
    bypass: 'localhost'
  }
}

test('the schema declares exactly the fields the interface has', () => {
  // Catches the case the deep-equal test cannot state as clearly: a field added to `Settings` and
  // never mentioned in the schema would come back missing, and the value would look like a default.
  assert.deepEqual(Object.keys(defaultsOf(SETTINGS_SCHEMA)).sort(), Object.keys(COMPLETE).sort())
})

test('a complete settings file survives untouched, including the api key', () => {
  const { value, report } = readSettings(structuredClone(COMPLETE))
  assert.deepEqual(value, COMPLETE)
  assert.equal(reportIsQuiet(report), true)
  // Stated separately because this one is destructive if it fails: the next save writes `value`.
  assert.equal(value.provider.apiKey, 'sk-live-abcdef')
})

test('a key this build does not know does not survive the read', () => {
  const { value, report } = readSettings({ ...structuredClone(COMPLETE), experimentalFlag: true })
  assert.equal('experimentalFlag' in (value as object), false)
  assert.deepEqual(report.unknown, ['experimentalFlag'])
  // Everything else is untouched: dropping an unknown key must not disturb known ones.
  assert.equal(value.provider.apiKey, 'sk-live-abcdef')
})

test('an unknown key inside provider is dropped and named by its path', () => {
  const raw = structuredClone(COMPLETE) as unknown as { provider: Record<string, unknown> }
  raw.provider.organizationId = 'org-1'
  const { value, report } = readSettings(raw)
  assert.equal('organizationId' in value.provider, false)
  assert.deepEqual(report.unknown, ['provider.organizationId'])
})

test('a value the appearance rules would fix is fixed and reported', () => {
  // 99 is out of the 0.8-1.4 range; the existing rule clamps rather than resets, and the schema must
  // agree with it instead of inventing a second answer.
  const raw = structuredClone(COMPLETE) as unknown as { appearance: Record<string, unknown> }
  raw.appearance.fontScale = 99
  const { value, report } = readSettings(raw)

  const expected = sanitizeAppearance(raw.appearance)
  assert.deepEqual(value.appearance, expected)
  assert.equal(value.appearance.fontScale, expected.fontScale)
  assert.ok(value.appearance.fontScale <= 1.4, 'clamped, not left at 99')
  assert.deepEqual(report.repaired.map((entry) => entry.key), ['appearance'])
  assert.match(report.repaired[0]?.reason ?? '', /repaired by the field's own rules/)
})

test('a proxy mode the build does not speak goes back to the default and says so', () => {
  const raw = structuredClone(COMPLETE) as unknown as { proxy: Record<string, unknown> }
  raw.proxy.mode = 'socks5h'
  const { value, report } = readSettings(raw)
  assert.deepEqual(value.proxy, sanitizeProxy(raw.proxy))
  assert.equal(value.proxy.mode, PROXY_DEFAULTS.mode)
  assert.deepEqual(report.repaired.map((entry) => entry.key), ['proxy'])
})

test('an unknown language is a repair, not a keepsake', () => {
  const raw = structuredClone(COMPLETE) as unknown as Record<string, unknown>
  raw.language = 'klingon'
  const { value, report } = readSettings(raw)
  assert.equal(value.language, 'system')
  assert.deepEqual(report.repaired.map((entry) => entry.key), ['language'])
})

test('a behaviour block with no sanitizer of its own still lands on its declared three fields', () => {
  const raw = structuredClone(COMPLETE) as unknown as { behaviour: Record<string, unknown> }
  raw.behaviour = { sessionLayout: 'sideways', tidyTabTitles: 'yes', routes: 'not a list' }
  const { value, report } = readSettings(raw)
  assert.deepEqual(value.behaviour, BEHAVIOUR_DEFAULTS)
  assert.deepEqual(report.repaired.map((entry) => entry.key), ['behaviour'])
})

test('a file written before the wizard existed does not become a first run', () => {
  const raw = structuredClone(COMPLETE) as unknown as Record<string, unknown>
  delete raw.firstRunDone
  const { value, report } = readSettings(raw)
  assert.equal(value.firstRunDone, true, 'an upgrade is not a first run')
  // Absence is not a repair: every old file is missing whatever was added after it was written, and
  // reporting that would make the log noisy enough to stop reading.
  assert.deepEqual(report.repaired, [])
  assert.ok(report.missing.includes('firstRunDone'))
})

test('appearance defaults are the ones the rest of the app uses', () => {
  const { value } = readSettings({})
  assert.deepEqual(value.appearance, APPEARANCE_DEFAULTS)
  assert.deepEqual(value.behaviour, BEHAVIOUR_DEFAULTS)
  assert.deepEqual(value.proxy, PROXY_DEFAULTS)
})

test('a root that is not an object is one complaint and a full set of defaults', () => {
  for (const bad of [null, [], 'settings', 7]) {
    const { value, report } = readSettings(bad)
    assert.equal(report.repaired.length, 1)
    assert.match(report.repaired[0]?.reason ?? '', /root is not an object/)
    assert.deepEqual(value, defaultsOf(SETTINGS_SCHEMA))
  }
})

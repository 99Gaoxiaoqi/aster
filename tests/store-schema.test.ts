/**
 * @kind regression
 *
 * The store schema does three things that are easy to get subtly wrong and impossible to notice from
 * the outside: it drops keys this build does not know, it puts an unusable value back to its default,
 * and it reports both. A version that forgot to report would look identical from the app's point of
 * view - the settings page would render, the values would be right - and the only evidence that
 * anything happened would be missing.
 *
 * The central property is **no extras survive**: the value that comes back contains exactly the
 * declared keys. `settings-store.ts` used to spread the parsed file over the defaults, which keeps an
 * older build's fields alive forever; the "no extras" test is what pins that shut.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  defaultsOf,
  describeReport,
  parseWithSchema,
  reportIsQuiet,
  type Schema
} from '../src/main/store-schema'

const SCHEMA: Schema = {
  theme: { kind: 'enum', values: ['system', 'light', 'dark'], default: 'system' },
  zoom: { kind: 'integer', default: 100, min: 50, max: 200 },
  firstRunDone: { kind: 'boolean', default: true },
  note: { kind: 'string', default: '' },
  recent: { kind: 'stringArray', default: [], limit: 3 },
  provider: {
    kind: 'object',
    default: {},
    nested: {
      model: { kind: 'string', default: 'default-model' },
      protocol: { kind: 'enum', values: ['openai-chat', 'anthropic-messages'], default: 'openai-chat' }
    }
  }
}

test('a file that is exactly this shape comes back untouched, with nothing to report', () => {
  // The control for every other test here: if this one started reporting, the others would be
  // describing a schema that repairs things it should leave alone.
  const raw = {
    theme: 'dark',
    zoom: 125,
    firstRunDone: false,
    note: 'hello',
    recent: ['a', 'b'],
    provider: { model: 'gpt', protocol: 'anthropic-messages' }
  }
  const { value, report } = parseWithSchema(SCHEMA, raw)
  assert.deepEqual(value, raw)
  assert.equal(reportIsQuiet(report), true)
  assert.deepEqual(report.missing, [])
})

test('a key from another build does not survive the read', () => {
  const { value, report } = parseWithSchema(SCHEMA, { theme: 'dark', experiment: true })
  assert.deepEqual(Object.keys(value as object).sort(), Object.keys(SCHEMA).sort())
  assert.equal('experiment' in (value as object), false)
  assert.deepEqual(report.unknown, ['experiment'])
})

test('a key from another build inside a nested object is dropped and named by its path', () => {
  const { value, report } = parseWithSchema(SCHEMA, { provider: { model: 'gpt', baseUrl: 'http://x' } })
  assert.deepEqual(value.provider, { model: 'gpt', protocol: 'openai-chat' })
  assert.deepEqual(report.unknown, ['provider.baseUrl'])
  // A key the nested object was missing is a normal absence, reported in its own list.
  assert.ok(report.missing.includes('provider.protocol'))
})

test('a value of the wrong type goes back to the default and says what it found', () => {
  const { value, report } = parseWithSchema(SCHEMA, { zoom: '125', firstRunDone: 'yes' })
  assert.equal(value.zoom, 100)
  assert.equal(value.firstRunDone, true)
  assert.deepEqual(report.repaired.map((entry) => entry.key), ['zoom', 'firstRunDone'])
  assert.match(report.repaired[0]?.reason ?? '', /wrong type \(string\)/)
})

test('a value the build does not understand is a repair, not a keepsake', () => {
  const { value, report } = parseWithSchema(SCHEMA, { theme: 'solarized', provider: { protocol: 'grpc' } })
  assert.equal(value.theme, 'system')
  assert.equal((value.provider as { protocol: string }).protocol, 'openai-chat')
  assert.deepEqual(report.repaired.map((entry) => entry.key), ['theme', 'provider.protocol'])
  assert.match(report.repaired[0]?.reason ?? '', /not one of system\|light\|dark \(solarized\)/)
})

test('an out-of-range number falls back instead of being clamped', () => {
  // Clamping would silently turn 300 into 200 and the file would look intentional next time.
  const { value, report } = parseWithSchema(SCHEMA, { zoom: 300, recent: [] })
  assert.equal(value.zoom, 100)
  assert.match(report.repaired[0]?.reason ?? '', /out of range \(300 > 200\)/)
})

test('an array keeps its usable entries and reports the ones it dropped', () => {
  const { value, report } = parseWithSchema(SCHEMA, { recent: ['a', 7, 'b', null] })
  assert.deepEqual(value.recent, ['a', 'b'])
  assert.deepEqual(report.repaired, [{ key: 'recent', reason: '2 unusable entries dropped' }])
})

test('an over-long array is truncated to the limit', () => {
  const { value } = parseWithSchema(SCHEMA, { recent: ['a', 'b', 'c', 'd'] })
  assert.deepEqual(value.recent, ['a', 'b', 'c'])
})

test('a root that is not an object is one repair, not one per field', () => {
  for (const bad of [null, [], 42, 'text']) {
    const { value, report } = parseWithSchema(SCHEMA, bad)
    assert.equal(report.repaired.length, 1, `one complaint for ${JSON.stringify(bad)}`)
    assert.equal(report.repaired[0]?.key, '')
    assert.match(report.repaired[0]?.reason ?? '', /root is not an object/)
    // Everything still has a value: a settings page that cannot render is worse than one on defaults.
    assert.deepEqual(value, defaultsOf(SCHEMA))
  }
})

test('missing fields are defaults but not repairs', () => {
  // An older file legitimately lacks a key added later. Calling that a repair would make every
  // upgrade noisy, and the noise is what makes people stop reading the log.
  const { value, report } = parseWithSchema(SCHEMA, {})
  assert.deepEqual(value, defaultsOf(SCHEMA))
  assert.deepEqual(report.repaired, [])
  assert.equal(report.missing.length, Object.keys(SCHEMA).length)
})

test('defaults are copies, so one read cannot change the next one', () => {
  const first = defaultsOf(SCHEMA) as { recent: string[] }
  first.recent.push('mutated')
  const second = defaultsOf(SCHEMA) as { recent: string[] }
  assert.deepEqual(second.recent, [])
})

test('the log line keeps "another build wrote this" apart from "this file disagreed with itself"', () => {
  const both = parseWithSchema(SCHEMA, { theme: 'solarized', experiment: 1 }).report
  const line = describeReport('settings.json', both)
  assert.match(line, /settings\.json: repaired 1: theme/)
  assert.match(line, /dropped 1 unknown: experiment/)

  const quiet = parseWithSchema(SCHEMA, { theme: 'dark' }).report
  assert.equal(describeReport('settings.json', quiet), '', 'a clean file must not print anything')
})

test('a key a build retired is dropped without being called a finding', () => {
  // Deleting a field is not finished when the code stops writing it: every saved file still carries it.
  // Without `retired`, each of those files prints one "unknown key" line on every launch - a warning
  // about something nobody can act on, which is how a log teaches people to stop reading it.
  const schema = {
    prefs: {
      kind: 'custom' as const,
      default: { on: true },
      parse: (raw: unknown) => ({ on: (raw as { on?: boolean } | null)?.on === true }),
      retired: ['old']
    }
  }
  const { value, report } = parseWithSchema(schema, { prefs: { on: false, old: 1 } })
  assert.deepEqual(value, { prefs: { on: false } }, 'the retired key is not put back')
  assert.deepEqual(report.unknown, [], 'a retired key is not an unknown key')

  // The same key without the declaration is exactly the noise being avoided - so this is not a
  // tautology about an empty list.
  const undeclared = { prefs: { ...schema.prefs, retired: undefined } }
  assert.deepEqual(parseWithSchema(undeclared, { prefs: { on: false, old: 1 } }).report.unknown, ['prefs.old'])
})

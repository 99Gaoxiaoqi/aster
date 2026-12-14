/**
 * @kind regression
 *
 * The runtime baseline is produced by a real Electron run (`scripts/extensions-runtime-baseline.mjs`).
 * This test does not pretend to repeat that run. It keeps the committed reading and the fixture that
 * produced it from drifting apart, and it refuses the two ways a runtime snapshot usually goes bad:
 * a per-launch id left in the file, and a case that was deleted from the runner but left in the
 * snapshot (or the reverse).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const SNAPSHOT = join(ROOT, 'tests', 'fixtures', 'extensions-runtime-baseline.json')
const RUNNER = join(ROOT, 'tests', 'fixtures', 'extensions', 'runtime-baseline', 'runner.js')
const MANIFEST = join(ROOT, 'tests', 'fixtures', 'extensions', 'runtime-baseline', 'manifest.json')
const FAMILIES = [
  'bookmarks',
  'history',
  'tabs',
  'downloads',
  'management',
  'identity',
  'offscreen',
  'debugger'
]

const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as {
  extensionId: string
  families: Record<string, Record<string, { ok: boolean; value?: unknown; error?: string }>>
}
const runner = readFileSync(RUNNER, 'utf8')

const caseNamesInRunner = (): string[] => {
  const names = new Set<string>()
  for (const pattern of [/runCase\(cases, '([^']+)'/g, /cases\['([^']+)'\]/g]) {
    for (const match of runner.matchAll(pattern)) names.add(match[1] ?? '')
  }
  return [...names].filter((name) => name !== '').sort()
}

test('the committed runtime snapshot covers all eight families', () => {
  assert.deepEqual(Object.keys(snapshot.families).sort(), [...FAMILIES].sort())
  for (const family of FAMILIES) {
    assert.ok(Object.keys(snapshot.families[family] ?? {}).length >= 2, `${family} has fewer than two cases`)
  }
})

test('the snapshot case list is exactly the fixture runner case list', () => {
  const inSnapshot = Object.values(snapshot.families).flatMap((family) => Object.keys(family)).sort()
  assert.deepEqual(caseNamesInRunner(), inSnapshot)
})

test('the snapshot has no per-launch extension id or tab id', () => {
  const text = JSON.stringify(snapshot)
  assert.doesNotMatch(text, /chrome-extension:\/\/[a-p]{32}\//, 'a real extension id was left in the snapshot')
  assert.equal(snapshot.extensionId, '__self__')
  for (const row of snapshot.families.tabs['tabs.query.all']?.value as Array<Record<string, unknown>>) {
    assert.match(String(row['id']), /^tab:\d+$/, 'tab ids must be normalised')
    assert.equal(row['windowId'], 'window:1')
  }
  for (const row of snapshot.families.debugger['debugger.getTargets']?.value as Array<Record<string, unknown>>) {
    assert.match(String(row['id']), /^target:\d+$/, 'debugger target ids must be normalised')
    assert.match(String(row['tabId']), /^tab:\d+$/, 'debugger tab ids must be normalised')
  }
  assert.match(
    String((snapshot.families.management['management.getAll']?.value as Array<Record<string, unknown>>)[0]?.['optionsUrl']),
    /^chrome-extension:\/\/__self__\//
  )
})

test('every family has a successful answer, and the fixture declares every permission it calls', () => {
  for (const family of FAMILIES) {
    const cases = Object.values(snapshot.families[family] ?? {})
    assert.ok(cases.some((entry) => entry.ok === true), `${family} has no successful answer`)
  }
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { permissions?: string[] }
  assert.deepEqual(
    [...(manifest.permissions ?? [])].sort(),
    ['bookmarks', 'debugger', 'downloads', 'history', 'identity', 'management', 'offscreen', 'tabGroups', 'tabs']
  )
})

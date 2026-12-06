/**
 * @kind regression
 *
 * The two rules that make one import safe around another and around failure: a category that throws does
 * not stop the rest, and a second run is refused while the first holds the lock. Multi-profile mapping is
 * pure and pinned here too: the first source profile always goes to Default.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  acquireImport,
  importRequestOf,
  importRunning,
  planTargetProfiles,
  runImportPlan,
  type CategoryOutcome
} from '../src/main/import/run'

const outcome = (imported: number): CategoryOutcome => ({
  status: 'done',
  imported,
  skipped: 0,
  failed: 0
})

test('the first source profile goes to Default; each later one becomes its own profile', () => {
  const plan = planTargetProfiles(
    [
      { profileDir: 'Default', profileName: 'Person 1', categories: ['bookmarks'] },
      { profileDir: 'Profile 1', profileName: 'Work', categories: ['cookies'] },
      { profileDir: 'Profile 2', categories: ['history'] }
    ],
    'default'
  )
  assert.deepEqual(plan, [
    { sourceDir: 'Default', profileName: '', kind: 'default', targetProfileId: 'default' },
    { sourceDir: 'Profile 1', profileName: 'Work', kind: 'create' },
    { sourceDir: 'Profile 2', profileName: '导入 Profile 2', kind: 'create' }
  ])
})

test('a throwing category is one failed result, not a failed run', async () => {
  const results = await runImportPlan(
    [
      {
        sourceDir: 'Default',
        targetProfileId: 'default',
        targetProfileName: 'Default',
        categories: ['cookies', 'bookmarks', 'history']
      }
    ],
    async (_entry, category) => {
      if (category === 'cookies') throw new Error('the key would not unlock')
      return outcome(category === 'bookmarks' ? 3 : 1)
    }
  )
  assert.deepEqual(
    results[0]?.results.map((result) => [result.category, result.status, result.imported]),
    [
      ['cookies', 'failed', 0],
      ['bookmarks', 'done', 3],
      ['history', 'done', 1]
    ]
  )
  assert.equal(results[0]?.results[0]?.message, 'the key would not unlock')
})

test('a long list of problems is bounded instead of printed in full', async () => {
  const long = Array.from({ length: 9 }, (_, index) => `problem ${index}`)
  const results = await runImportPlan(
    [{ sourceDir: 'Default', targetProfileId: 'default', targetProfileName: 'Default', categories: ['tabs'] }],
    async () => ({ status: 'partial', imported: 1, skipped: 0, failed: 8, problems: long })
  )
  assert.equal(results[0]?.results[0]?.problems?.length, 6)
  assert.match(results[0]?.results[0]?.problems?.at(-1) ?? '', /还有 4 条问题/)
})

test('the import lock admits one run and forgets it on release', () => {
  assert.equal(importRunning(), false)
  const release = acquireImport()
  assert.notEqual(release, null)
  assert.equal(importRunning(), true)
  assert.equal(acquireImport(), null)
  release?.()
  release?.() // releasing twice is harmless
  assert.equal(importRunning(), false)
  const again = acquireImport()
  assert.notEqual(again, null)
  again?.()
})

test('a request is narrowed: known source and categories, one directory name per profile', () => {
  const valid = importRequestOf(
    {
      sourceId: 'chrome',
      profiles: [{ profileDir: 'Default', profileName: 'Person 1', categories: ['cookies', 'unknown', 'tabs'] }]
    },
    'default'
  )
  assert.deepEqual(valid, {
    sourceId: 'chrome',
    profiles: [{ profileDir: 'Default', profileName: 'Person 1', categories: ['cookies', 'tabs'] }]
  })

  for (const bad of [
    { sourceId: 'firefox', profiles: [{ profileDir: 'Default', categories: ['cookies'] }] },
    { sourceId: 'chrome', profiles: [] },
    // A path traversal would read a different profile, or a different user's files.
    { sourceId: 'chrome', profiles: [{ profileDir: '..\\Profile 1', categories: ['cookies'] }] },
    { sourceId: 'chrome', profiles: [{ profileDir: 'C:\\secret', categories: ['cookies'] }] },
    { sourceId: 'chrome', profiles: [{ profileDir: '', categories: ['cookies'] }] },
    { sourceId: 'chrome', profiles: [{ profileDir: 'Default', categories: [] }] },
    {
      sourceId: 'chrome',
      profiles: [
        { profileDir: 'Default', categories: ['cookies'] },
        { profileDir: 'Default', categories: ['tabs'] }
      ]
    }
  ]) {
    assert.equal(importRequestOf(bad, 'default'), null, JSON.stringify(bad))
  }
})

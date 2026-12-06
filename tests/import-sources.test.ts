/**
 * @kind regression
 *
 * Browser detection reads what Chromium actually writes: a `Local State` profile list in the browser's
 * own order, the six browsers the import supports, and a fallback for a profile list that cannot be read.
 * Paths are built from the environment, so the test is a fixture rather than a machine.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  browserCatalogue,
  detectSources,
  listSourceProfiles,
  parseLocalStateProfiles,
  type SourceIo
} from '../src/main/import/sources'

const localState = JSON.stringify({
  profile: {
    info_cache: {
      Default: { name: 'Person 1' },
      'Profile 1': { name: 'Work' },
      'Profile 2': { name: '' }
    },
    profiles_order: ['Profile 1', 'Default', 'Profile 2']
  }
})

const ioWith = (files: Record<string, string>, dirs: Record<string, string[]> = {}, times: Record<string, number> = {}): SourceIo => ({
  exists: (path) =>
    path in files ||
    path in dirs ||
    path in times ||
    Object.entries(dirs).some(
      ([dir, names]) => path.startsWith(`${dir}\\`) && names.includes(path.slice(dir.length + 1))
    ),
  readText: (path) => files[path] ?? null,
  readdir: (dir) => dirs[dir] ?? [],
  mtime: (path) => times[path] ?? 0
})

test('the catalogue covers the six supported browsers, and Arc only when its Store package exists', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }
  const withoutArc = browserCatalogue(env, 'win32', () => []).map((browser) => browser.id)
  assert.deepEqual(withoutArc, ['chrome', 'edge', 'brave', 'vivaldi', 'dia'])

  const withArc = browserCatalogue(env, 'win32', (dir) =>
    dir.endsWith('Packages') ? ['TheBrowserCompany.Arc_abc123', 'Other'] : []
  )
  const arc = withArc.find((browser) => browser.id === 'arc')
  assert.ok(arc !== undefined)
  assert.match(arc.root, /Packages\\TheBrowserCompany\.Arc_abc123\\LocalCache\\Local\\Arc\\User Data$/)
  // No other platform has these Windows paths; an empty list is the honest answer, not a guess.
  assert.deepEqual(browserCatalogue(env, 'darwin', () => []), [])
})

test('Local State profiles keep the browser order and its names, not the directory names', () => {
  const profiles = parseLocalStateProfiles(localState)
  assert.deepEqual(
    profiles?.map((profile) => [profile.dir, profile.name]),
    [
      ['Profile 1', 'Work'],
      ['Default', 'Person 1'],
      // A blank name falls back to the directory rather than rendering an empty row.
      ['Profile 2', 'Profile 2']
    ]
  )
})

test('a profile listed but with no directory is not offered', () => {
  const root = 'C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data'
  const io = ioWith(
    { [`${root}\\Local State`]: localState },
    { [root]: ['Profile 1', 'Default'] }
  )
  const profiles = listSourceProfiles(root, io)
  assert.deepEqual(profiles.map((profile) => profile.dir), ['Profile 1', 'Default'])
})

test('an unreadable Local State falls back to Chromium’s own directory names', () => {
  const root = 'C:\\Chrome\\User Data'
  const io = ioWith({}, { [root]: ['Default', 'Profile 2', 'Crashpad', 'System Profile'] })
  assert.deepEqual(listSourceProfiles(root, io).map((profile) => profile.dir), ['Default', 'Profile 2'])
})

test('detection reports installed browsers with profiles, most recently used first', () => {
  const chromeRoot = 'C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data'
  const edgeRoot = 'C:\\Users\\x\\AppData\\Local\\Microsoft\\Edge\\User Data'
  const io = ioWith(
    {
      [`${chromeRoot}\\Local State`]: localState,
      [`${edgeRoot}\\Local State`]: JSON.stringify({
        profile: { info_cache: { Default: { name: 'Edge' } } }
      })
    },
    {
      [chromeRoot]: ['Default', 'Profile 1'],
      [edgeRoot]: ['Default']
    },
    {
      [`${chromeRoot}\\Profile 1`]: 500,
      [`${chromeRoot}\\Default`]: 100,
      [`${edgeRoot}\\Default`]: 300
    }
  )
  const found = detectSources({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, io, 'win32', () => false)
  assert.deepEqual(found.map((source) => source.id), ['chrome', 'edge'])
  assert.equal(found[0]?.profiles[0]?.dir, 'Profile 1')
  assert.equal(found[0]?.running, false)
})

test('a browser without Local State is not offered, and neither is one with no profile', () => {
  const io = ioWith({}, { 'C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data': [] })
  assert.deepEqual(detectSources({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, io, 'win32'), [])
})

/**
 * @kind regression
 *
 * Profiles: the list's state machine, the partition and file names that keep profiles apart, and the
 * migration that puts every file written before profiles existed into Default.
 *
 * The interesting cases are the hand-edited file and the deleted profile: both arrive as "a space names
 * a profile that is not there", and both have one answer that keeps the app renderable - Default. The
 * isolation checks use the real stores over two paths, because "only this profile's history" is a claim
 * about files, not about a filter that a future writer could bypass.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_PROFILE_ID,
  MAX_PROFILES,
  defaultProfile,
  keptProfileId,
  partitionDir,
  partitionOf,
  profileDataPath,
  profileOfSpace,
  sanitizeProfiles,
  sanitizeProfilesReport,
  spaceCountInProfile,
  withProfileAdded,
  withProfileRemoved,
  withProfileRenamed,
  type Profile
} from '../src/shared/profiles'
import { ProfileStore } from '../src/main/profile-store'
import { SpacesStore, sanitizeSpaces } from '../src/main/spaces-store'
import { HistoryStore } from '../src/main/history-store'
import { BookmarkStore } from '../src/main/bookmark-store'

const createdDirs: string[] = []
const scratchDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

test.after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Litter is not a result.
    }
  }
})

test('a missing profiles file is Default, first and named', () => {
  const state = sanitizeProfiles(undefined)
  assert.equal(state.profiles.length, 1)
  assert.equal(state.profiles[0]?.id, DEFAULT_PROFILE_ID)
  assert.equal(state.profiles[0]?.name, 'Default')
})

test('Default stays first even when the file lists it second, and its name is kept', () => {
  const state = sanitizeProfiles({
    profiles: [
      { id: 'work', name: 'Work', createdAt: 10 },
      { id: 'default', name: 'Everything', createdAt: 1 }
    ]
  })
  assert.deepEqual(state.profiles.map((profile) => profile.id), [DEFAULT_PROFILE_ID, 'work'])
  assert.equal(state.profiles[0]?.name, 'Everything')
})

test('an unusable or repeated profile record is dropped, and one with no name gets one', () => {
  const parsed = sanitizeProfilesReport({
    profiles: [
      { id: 'work', name: 'Work' },
      { id: 'work', name: 'Duplicate' },
      { id: 'Bad Id', name: 'Spaces and colons are not folder names' },
      { id: 'personal', name: '   ' },
      'not an object'
    ]
  })
  assert.deepEqual(parsed.state.profiles.map((profile) => profile.id), [DEFAULT_PROFILE_ID, 'work', 'personal'])
  assert.equal(parsed.state.profiles[2]?.name, 'Profile 3')
  assert.ok(parsed.repaired.length >= 3, 'every repair is reported rather than silently made')
})

test('the list cannot grow past its cap', () => {
  const many = Array.from({ length: MAX_PROFILES + 5 }, (_value, index) => ({
    id: `p${index}`,
    name: `P${index}`,
    createdAt: index
  }))
  const state = sanitizeProfiles({ profiles: many })
  assert.equal(state.profiles.length, MAX_PROFILES)
})

test('adding, renaming and removing a profile keeps Default and refuses what cannot be', () => {
  const start: Profile[] = [defaultProfile()]
  const added = withProfileAdded(start, 'work', 'Work', 5)
  assert.deepEqual(added.map((profile) => profile.id), [DEFAULT_PROFILE_ID, 'work'])

  assert.deepEqual(withProfileAdded(added, 'work', 'Again').map((profile) => profile.id), [DEFAULT_PROFILE_ID, 'work'])
  assert.deepEqual(withProfileAdded(added, DEFAULT_PROFILE_ID, 'Nope').map((profile) => profile.name), ['Default', 'Work'])
  assert.equal(withProfileAdded(added, 'Bad Id', 'Nope').length, 2)

  const renamed = withProfileRenamed(added, 'work', '  Office  ')
  assert.equal(renamed[1]?.name, 'Office')
  assert.equal(withProfileRenamed(added, 'work', '   ')[1]?.name, 'Work')

  assert.equal(withProfileRemoved(added, DEFAULT_PROFILE_ID), null)
  assert.equal(withProfileRemoved(added, 'unknown'), null)
  assert.deepEqual(withProfileRemoved(added, 'work')?.map((profile) => profile.id), [DEFAULT_PROFILE_ID])
})

test('Default and another profile live in different places', () => {
  assert.deepEqual(profileDataPath(DEFAULT_PROFILE_ID, 'history.jsonl'), ['history.jsonl'])
  assert.deepEqual(profileDataPath('work', 'history.jsonl'), ['Profiles', 'work', 'history.jsonl'])
  assert.equal(partitionOf('work'), 'persist:aster-profile-work')
  assert.deepEqual(partitionDir('work'), ['Partitions', 'aster-profile-work'])
  assert.equal(keptProfileId('work', () => true), 'work')
  assert.equal(keptProfileId('gone', () => false), DEFAULT_PROFILE_ID)
  assert.equal(keptProfileId(undefined, () => true), DEFAULT_PROFILE_ID)
  assert.equal(profileOfSpace({ profileId: 'work' }), 'work')
  assert.equal(profileOfSpace({ profileId: 'Bad Id' }), DEFAULT_PROFILE_ID)
})

test('a spaces file from before profiles puts every space in Default', () => {
  const raw = {
    spaces: [{ id: 'a', name: 'A', colour: 'sky', tabs: [], activeIndex: 0 }],
    activeSpaceId: 'a'
  }
  const state = sanitizeSpaces(raw, () => true)
  assert.equal(state.spaces[0]?.profileId, DEFAULT_PROFILE_ID)
})

test('a space naming a deleted profile lands in Default and says so', () => {
  const raw = {
    spaces: [
      { id: 'a', name: 'A', colour: 'sky', tabs: [], activeIndex: 0, profileId: 'gone' },
      { id: 'b', name: 'B', colour: 'sky', tabs: [], activeIndex: 0, profileId: 'work' }
    ],
    activeSpaceId: 'a'
  }
  const parsed = sanitizeSpaces(raw, (id) => id === 'work')
  assert.deepEqual(parsed.spaces.map((space) => space.profileId), [DEFAULT_PROFILE_ID, 'work'])
})

test('moving a space changes only that space, and a removed profile moves all of its own', () => {
  const file = path.join(scratchDir('aster-profiles-spaces-'), 'spaces.json')
  const known = new Set(['work', 'home'])
  const store = new SpacesStore(file, (id) => known.has(id))
  const first = store.activeSpace()
  const second = store.create('Work', 'iris', 'work')
  const third = store.create('Home', 'mint', 'work')

  assert.equal(store.profileOf(second.id), 'work')
  assert.equal(store.setProfile(second.id, 'home')?.profileId, 'home')
  assert.equal(store.setProfile(second.id, 'missing'), null)
  assert.equal(store.profileOf(second.id), 'home')

  assert.equal(store.removeProfile('work'), 1)
  assert.equal(store.profileOf(third.id), DEFAULT_PROFILE_ID)
  assert.equal(store.profileOf(first.id), DEFAULT_PROFILE_ID)
  assert.equal(store.removeProfile(DEFAULT_PROFILE_ID), 0)

  assert.equal(spaceCountInProfile(store.state().spaces, DEFAULT_PROFILE_ID), 2)
  assert.equal(spaceCountInProfile(store.state().spaces, 'home'), 1)
})

test('ProfileStore keeps Default first across a reopen and refuses to remove it', () => {
  const file = path.join(scratchDir('aster-profiles-store-'), 'profiles.json')
  const store = new ProfileStore(file)
  assert.deepEqual(store.list().map((profile) => profile.id), [DEFAULT_PROFILE_ID])

  const made = store.create('Work')
  assert.ok(made)
  assert.equal(store.rename(made!.id, 'Office')?.name, 'Office')
  assert.equal(store.remove(DEFAULT_PROFILE_ID), false)
  assert.equal(store.remove('unknown'), false)

  const reopened = new ProfileStore(file)
  assert.deepEqual(reopened.list().map((profile) => profile.name), ['Default', 'Office'])
  assert.equal(reopened.remove(made!.id), true)
  assert.deepEqual(new ProfileStore(file).list().map((profile) => profile.id), [DEFAULT_PROFILE_ID])
})

test('a hand-edited profiles file cannot lose Default or make two profiles share an id', () => {
  const file = path.join(scratchDir('aster-profiles-bad-'), 'profiles.json')
  writeFileSync(
    file,
    JSON.stringify({ profiles: [{ id: 'work', name: 'Work' }, { id: 'work', name: 'Again' }, { id: '../escape', name: 'Bad' }] }),
    'utf8'
  )
  const store = new ProfileStore(file)
  assert.deepEqual(store.list().map((profile) => profile.id), [DEFAULT_PROFILE_ID, 'work'])
  assert.equal(store.has(DEFAULT_PROFILE_ID), true)
})

test('two profiles keep separate histories and bookmarks on disk', () => {
  const dir = scratchDir('aster-profiles-data-')
  const historyPath = (id: string): string => path.join(dir, ...profileDataPath(id, 'history.jsonl'))
  const bookmarkPath = (id: string): string => path.join(dir, ...profileDataPath(id, 'bookmarks.json'))

  const workHistory = new HistoryStore(historyPath('work'))
  const homeHistory = new HistoryStore(historyPath('home'))
  const workBookmarks = new BookmarkStore(bookmarkPath('work'))
  const homeBookmarks = new BookmarkStore(bookmarkPath('home'))

  workHistory.append({ title: 'Work page', url: 'https://work.example/', owner: 'user' })
  homeHistory.append({ title: 'Home page', url: 'https://home.example/', owner: 'user' })
  workBookmarks.add('https://work.example/bookmark', 'Work bookmark', 1)
  homeBookmarks.add('https://home.example/bookmark', 'Home bookmark', 2)

  assert.deepEqual(workHistory.list().map((visit) => visit.url), ['https://work.example/'])
  assert.deepEqual(homeHistory.list().map((visit) => visit.url), ['https://home.example/'])
  assert.deepEqual(workHistory.suggest({ query: 'home' }), [])
  assert.deepEqual(workBookmarks.list().map((entry) => entry.url), ['https://work.example/bookmark'])
  assert.deepEqual(homeBookmarks.list().map((entry) => entry.url), ['https://home.example/bookmark'])
})

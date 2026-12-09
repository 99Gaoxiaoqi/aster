/**
 * @kind regression
 *
 * The toolbar's pins on disk, exercised without a window, a bridge or React.
 *
 * The defect this answers is "I pinned it, it came back without it". The states below are the ones that
 * decide whether that stays fixed, and every one of them is a file-on-disk state rather than an API
 * state: no file at all, a file written by this build, a file written by an older one (a bare array), a
 * file somebody edited by hand, a file that was being written when the app died, and the two states that
 * look identical in a careless implementation - **an empty list** (the user unpinned everything, which
 * has to survive) and **a missing file** (nothing was ever saved, so the defaults apply).
 *
 * Restart is simulated by constructing a second store over the same path. That is not the same thing as
 * quitting the app; it is the part of it that can be checked here, and saying so is better than calling
 * it "verified across restarts".
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { sanitizeToolbarIds, toolbarFileValue, ToolbarStore } from '../src/main/toolbar-store.js'
import { ACTIONS } from '../src/shared/actions.js'
import { DEFAULT_TOOLBAR_PINS, FIXED_TOOLBAR_IDS, TOOLBAR_LIMIT } from '../src/shared/toolbar.js'

const createdDirs: string[] = []
const scratchDir = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-toolbar-'))
  createdDirs.push(dir)
  return dir
}

import { after } from 'node:test'

after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // A directory held open by another process is not this test's failure to report.
    }
  }
})

const fileIn = (dir: string): string => path.join(dir, 'toolbar.json')

test('a file this build wrote reads back as the same list, in the same order', () => {
  const file = fileIn(scratchDir())
  const first = new ToolbarStore(file)
  first.pin('tabs:create')
  first.pin('history:open') // fixed: never stored
  first.pin('window:new')

  // A second store over the same path is the restart this can check: same bytes, same answer.
  const second = new ToolbarStore(file)
  assert.deepEqual(second.list(), ['settings:open', 'tabs:create', 'window:new'])
})

test('missing file means "nothing was ever saved", so the defaults apply', () => {
  const store = new ToolbarStore(fileIn(scratchDir()))
  assert.deepEqual(store.list(), [...DEFAULT_TOOLBAR_PINS])
  assert.equal(store.corruptFile(), null, 'nothing was kept aside, because nothing was there')
})

test('an empty list is a real choice: it survives a restart instead of falling back to the defaults', () => {
  const file = fileIn(scratchDir())
  const first = new ToolbarStore(file)
  first.unpin('settings:open')
  assert.deepEqual(first.list(), [])
  assert.deepEqual(new ToolbarStore(file).list(), [])
})

test('a bare array written before the versioned shape still loads, and the next write upgrades it', () => {
  const file = fileIn(scratchDir())
  writeFileSync(file, JSON.stringify(['tabs:create', 'window:new']))
  const store = new ToolbarStore(file)
  assert.deepEqual(store.list(), ['tabs:create', 'window:new'])

  store.pin('tabs:close')
  const written = JSON.parse(readFileSync(file, 'utf8')) as unknown
  assert.deepEqual(written, { version: 1, ids: ['tabs:create', 'window:new', 'tabs:close'] })
})

test('ids this build cannot draw are dropped when read, not rendered as dead buttons', () => {
  assert.deepEqual(sanitizeToolbarIds({ version: 1, ids: ['tabs:create', 'no:suchAction', 42, null] }), ['tabs:create'])
})

test('the two fixed buttons are never pins, whatever the file says', () => {
  assert.deepEqual(sanitizeToolbarIds(['history:open', 'tabs:create', 'skills:open']), ['tabs:create'])
})

test('a duplicate collapses to its first position', () => {
  assert.deepEqual(sanitizeToolbarIds(['tabs:create', 'window:new', 'tabs:create']), ['tabs:create', 'window:new'])
})

test('a list past the limit keeps its head rather than being discarded', () => {
  // Built from the real action table: a hand-written list would go stale the first time an action is
  // renamed, and this test would then be measuring its own literals instead of the rule.
  const pinnable = ACTIONS.map((action) => action.id).filter((id) => !FIXED_TOOLBAR_IDS.has(id))
  assert.ok(pinnable.length > TOOLBAR_LIMIT, 'the table has to be longer than the bar for this to mean anything')
  const kept = sanitizeToolbarIds(pinnable)
  assert.equal(kept.length, TOOLBAR_LIMIT)
  assert.deepEqual(kept, pinnable.slice(0, TOOLBAR_LIMIT), 'the head is kept, in order')
})

test('a file whose shape cannot be understood is kept aside and the profile falls back to defaults', () => {
  const dir = scratchDir()
  const file = fileIn(dir)
  writeFileSync(file, '{"ids": "not-a-list"}')
  const store = new ToolbarStore(file)
  assert.deepEqual(store.list(), [...DEFAULT_TOOLBAR_PINS])
  assert.equal(store.corruptFile(), file + '.corrupt')
  assert.equal(readFileSync(file + '.corrupt', 'utf8'), '{"ids": "not-a-list"}', 'the corrupt bytes survive')
  assert.equal(readFileSync(file, 'utf8'), '{"ids": "not-a-list"}', 'the original is not overwritten by reading')
})

test('a second launch over the same corrupt file does not leave a second copy', () => {
  const dir = scratchDir()
  const file = fileIn(dir)
  writeFileSync(file, 'not json at all')

  new ToolbarStore(file)
  new ToolbarStore(file)
  new ToolbarStore(file)

  assert.deepEqual(readdirSync(dir).sort(), ['toolbar.json', 'toolbar.json.corrupt'])
})

test('pin and unpin write through, and a refused pin writes nothing', () => {
  const dir = scratchDir()
  const file = fileIn(dir)
  const store = new ToolbarStore(file)
  store.pin('tabs:create')
  const before = readFileSync(file, 'utf8')

  assert.deepEqual(store.pin('history:open'), ['settings:open', 'tabs:create'], 'a fixed id is refused')
  assert.deepEqual(store.pin('tabs:create'), ['settings:open', 'tabs:create'], 'a duplicate is refused')
  assert.equal(readFileSync(file, 'utf8'), before, 'a refused pin must not rewrite the file')

  assert.deepEqual(store.unpin('tabs:create'), ['settings:open'])
  assert.deepEqual(new ToolbarStore(file).list(), ['settings:open'])
})

test('reorder stores the order it was given, after the same validation', () => {
  const file = fileIn(scratchDir())
  const store = new ToolbarStore(file)
  store.pin('tabs:create')
  store.pin('window:new')

  const saved = store.reorder(['window:new', 'history:open', 'tabs:create', 'window:new'])
  assert.deepEqual(saved, ['window:new', 'tabs:create'], 'fixed ids and duplicates are dropped by the same rule')
  assert.deepEqual(new ToolbarStore(file).list(), ['window:new', 'tabs:create'])
})

test('a write that cannot happen throws, and the store keeps answering with what is on disk', () => {
  // Reachable without a special filesystem: a directory where the file should be makes the atomic
  // rename fail. The bar's rollback depends on this being an error rather than a quiet success, and on
  // the store not remembering a list the next launch will not have.
  const dir = scratchDir()
  const file = fileIn(dir)
  mkdirSync(file, { recursive: true })
  const store = new ToolbarStore(file)

  assert.throws(() => store.pin('tabs:create'), 'a failed write has to reach the caller')
  assert.deepEqual(store.list(), [...DEFAULT_TOOLBAR_PINS], 'memory did not move ahead of the disk')

  rmSync(file, { recursive: true, force: true })
  assert.deepEqual(store.pin('tabs:create'), ['settings:open', 'tabs:create'], 'the same call works once the path is usable')
})

test('the file shape carries a version, so a later change can be told apart from this one', () => {
  assert.deepEqual(toolbarFileValue(['a']), { version: 1, ids: ['a'] })
})

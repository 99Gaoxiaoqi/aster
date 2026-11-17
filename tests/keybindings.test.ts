/**
 * @kind detection
 *
 * Rebinding keys, without a window.
 *
 * The part that matters is what a saved file means: an override is a decision, `undefined` is no
 * opinion, and two actions on one key is a refusal rather than a silent winner. Each of those, done
 * wrong, is a shortcut that looks configured and does not work.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ACTIONS } from '../src/shared/actions.js'
import { acceleratorFor, collisions, overrideProblem, sameAccelerator, sanitizeOverrides } from '../src/main/keybindings.js'

const byId = (id: string) => ACTIONS.find((action) => action.id === id)!

test('no override means the table’s key', () => {
  const action = byId('tabs:create')
  assert.equal(acceleratorFor(action, {}), action.accelerator)
})

test('an override replaces the key, and null means deliberately unbound', () => {
  const action = byId('tabs:create')
  assert.equal(acceleratorFor(action, { 'tabs:create': 'CmdOrCtrl+Alt+N' }), 'CmdOrCtrl+Alt+N')
  assert.equal(acceleratorFor(action, { 'tabs:create': null }), null)
})

test('accelerators compare by shape, not by spelling', () => {
  assert.equal(sameAccelerator('Ctrl+Shift+T', 'ctrl+shift+t'), true)
  assert.equal(sameAccelerator('CmdOrCtrl+Shift+T', 'Ctrl+Shift+T'), false, 'CmdOrCtrl and Ctrl differ on a Mac')
  assert.equal(sameAccelerator('Ctrl+T', 'Ctrl+Shift+T'), false)
  assert.equal(sameAccelerator('Ctrl+T', 'Ctrl+Alt+T'), false)
})

test('a file with an unknown action or a bad key is reported, not applied', () => {
  const { overrides, problems } = sanitizeOverrides({
    'tabs:create': 'CmdOrCtrl+Alt+N',
    'page:devtool': 'F12',
    'tabs:close': 'Ctrl+',
    'tabs:reload': null
  })
  assert.deepEqual(overrides, { 'tabs:create': 'CmdOrCtrl+Alt+N', 'tabs:reload': null })
  assert.equal(problems.length, 2, `expected two refusals, got ${JSON.stringify(problems)}`)
  assert.match(problems.map((problem) => problem.id).join(','), /page:devtool/)
  assert.match(problems.map((problem) => problem.id).join(','), /tabs:close/)
})

test('a rebind that collides with an untouched action is a collision', () => {
  // `Ctrl+T` is new-tab in the table; moving close onto it must be refused, not resolved.
  const overrides = { 'tabs:close': 'CmdOrCtrl+T' }
  const found = collisions(overrides)
  assert.equal(found.length >= 1, true, 'a collision with an untouched action went unreported')
  assert.ok(found[0]?.ids.includes('tabs:close'), `ids: ${found[0]?.ids.join(',')}`)
  assert.match(overrideProblem(overrides) ?? '', /按不动/)
})

test('a clean set of overrides has no problem', () => {
  assert.equal(overrideProblem({}), null)
  assert.equal(overrideProblem({ 'tabs:create': 'CmdOrCtrl+Alt+N' }), null)
})

test('unbinding an action removes it from the collision check', () => {
  // Two actions cannot collide if one of them answers to nothing.
  const bound = collisions({})
  assert.deepEqual(bound, [], 'the table itself has a collision, which another test should have caught')
  assert.deepEqual(collisions({ 'tabs:create': null }), [])
})

test('every action with a key in the table is rebindable, and nothing else is', () => {
  const withKey = ACTIONS.filter((action) => action.accelerator !== null)
  assert.ok(withKey.length > 5, 'the table has almost no keys, so this test proves nothing')
  const payload = Object.fromEntries(withKey.map((action) => [action.id, 'CmdOrCtrl+Alt+K']))
  const { overrides, problems } = sanitizeOverrides(payload)
  assert.deepEqual(problems, [])
  assert.equal(Object.keys(overrides).length, withKey.length)
})

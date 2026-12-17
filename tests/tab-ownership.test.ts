/**
 * @kind behavior
 *
 * Owner is a caller identity, not a display flag. A built-in conversation may read its own tabs in
 * every Profile and the user's tabs across Profiles (#239); it may not read another conversation's
 * tab. External callers wait for the explicit grant path and are refused here.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { accessFor, callerCanAccessTab, decideOpenAgentTab } from '../src/main/tab-ownership.js'

test('a conversation owns its own agent tabs', () => {
  assert.equal(callerCanAccessTab('A', 'A', 4, 2), true)
  assert.equal(callerCanAccessTab('A', 'B', 4, 2), false)
})

test('#239 the user tabs are readable across Profiles, but a tab the user took over is not', () => {
  assert.equal(callerCanAccessTab('A', 'user', 4, 4), true)
  assert.equal(callerCanAccessTab('A', 'user', 4, 2), true, 'an inactive user tab in another Profile is readable')
  assert.equal(callerCanAccessTab('A', undefined, 4, 2), true, 'legacy owner means user')
  assert.equal(
    callerCanAccessTab('A', 'user', 4, 4, 'A'),
    false,
    'a tab taken over by the user is no longer readable by the agent that opened it'
  )
  const otherProfileOwn = { id: 6, owner: 'A', profileId: 'work', url: 'https://own.test/' }
  const otherProfileUser = { id: 7, owner: 'user', profileId: 'work', url: 'https://user.test/' }
  const otherAgent = { id: 8, owner: 'B', profileId: 'work', url: 'https://other.test/' }
  assert.equal(accessFor('A', otherProfileOwn, 7), true, 'own agent tab in another Profile')
  assert.equal(accessFor('A', otherProfileUser, 4), true, 'user tab in another Profile')
  assert.equal(accessFor('A', otherAgent, 7), false, 'another conversation owns its agent tab')
})

test('an external caller is denied even for an active tab', () => {
  assert.equal(callerCanAccessTab('external:codex', 'external:codex', 4, 4), false)
  assert.equal(callerCanAccessTab('external:codex', 'user', 4, 4), false)
})
test('an external grant reaches only its own tabs or the foreground user tab', () => {
  const grant = { caller: 'external:s1', profile: 'p1' }
  const own = { id: 4, owner: 'external:s1', profileId: 'p1', url: 'https://own.test/' }
  const user = { id: 5, owner: 'user', profileId: 'p1', url: 'https://user.test/' }
  assert.equal(accessFor('external:s1', own, null, grant), true)
  assert.equal(accessFor('external:s2', own, null, grant), false)
  assert.equal(accessFor('external:s1', user, 5, grant), true)
  assert.equal(accessFor('external:s1', user, 6, grant), false)
  assert.equal(accessFor('external:s1', { ...own, profileId: 'p2' }, null, grant), false)
  assert.equal(accessFor('external:s1', { ...own, private: true, profileId: null }, null, grant), false)
  assert.equal(accessFor('external:s1', own, null), false, 'no explicit grant is not access')
})


test('the per-task limit counts by owner, not by the caller supplied group name', () => {
  const own = Array.from({ length: 20 }, () => ({ agent: true, owner: 'A' }))
  assert.equal(decideOpenAgentTab('A', own, 20, 24), 'owner-limit')
  const other = Array.from({ length: 20 }, () => ({ agent: true, owner: 'B' }))
  assert.equal(decideOpenAgentTab('A', other, 20, 24), 'ok')
  const all = Array.from({ length: 24 }, (_, index) => ({ agent: true, owner: `${index}` }))
  assert.equal(decideOpenAgentTab('new', all, 20, 24), 'total-limit')
})

test('the agent process sends its chat id as the owner and the host consumes it', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '')
  const agent = readFileSync(path.join(root, 'src/agent/index.ts'), 'utf8')
  const host = readFileSync(path.join(root, 'src/main/agent-host.ts'), 'utf8')
  assert.match(agent, /ownerForChat\(session\.chat\.id\)/)
  assert.match(agent, /ownerForAgent\(process\.pid\)/)
  assert.match(host, /message\.owner \?\? this\.fallbackOwner/)
  assert.match(host, /ownerForAgent\(process\.pid\)/)
  assert.match(host, /runBrowserMethod\(message\.id, message\.method, message\.params, message\.owner/)
})

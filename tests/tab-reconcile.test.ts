/**
 * @kind behavior
 *
 * One fixture, three orphan forms, and the live controls beside them.
 *
 * The three forms are the point: an "orphan is gone" reading cannot tell which identity rule ran.
 * The live rows are the negative control: a matcher that clears every non-user owner must fail here,
 * not look successful on the orphan rows alone.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { reconcileTabOwner } from '../src/main/tab-reconcile.js'

const live = new Set(['chat:A', 'agent:4242', 'external:live'])

test('deleted chat, stale agent pid and ended external session all become user', () => {
  const cases = [
    { name: 'deleted chat', owner: 'chat:gone', openedBy: 'chat:gone' },
    { name: 'stale agent pid', owner: 'agent:1', openedBy: 'agent:1' },
    { name: 'ended external session', owner: 'external:ended', openedBy: 'external:ended' }
  ]
  for (const entry of cases) {
    assert.deepEqual(
      reconcileTabOwner(entry.owner, entry.openedBy, live),
      { owner: 'user', orphan: true, changed: true },
      `${entry.name} was not reconciled to a user-owned tab`
    )
  }
})

test('live chats, the current agent and live external sessions are never cleared', () => {
  for (const owner of ['chat:A', 'agent:4242', 'external:live']) {
    assert.deepEqual(
      reconcileTabOwner(owner, owner, live),
      { owner, openedBy: owner, orphan: false, changed: false },
      `${owner} was incorrectly treated as an orphan`
    )
  }
  assert.deepEqual(reconcileTabOwner('user', undefined, live), {
    owner: 'user',
    orphan: false,
    changed: false
  })
})

test('an orphan drops openedBy even when it names a live caller', () => {
  assert.deepEqual(reconcileTabOwner('chat:gone', 'chat:A', live), {
    owner: 'user',
    orphan: true,
    changed: true
  })
})

test('a live owner with dead provenance keeps its owner and drops the hand-back path', () => {
  assert.deepEqual(reconcileTabOwner('chat:A', 'chat:gone', live), {
    owner: 'chat:A',
    orphan: false,
    changed: true
  })
  assert.deepEqual(reconcileTabOwner('user', 'external:ended', live), {
    owner: 'user',
    orphan: false,
    changed: true
  })
})

test('startup asks the live agent for identities and reconciles each regular window', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the wiring assertion')
  const main = readFileSync(path.join(root, 'src/main/index.ts'), 'utf8')
  const host = readFileSync(path.join(root, 'src/main/agent-host.ts'), 'utf8')
  const agent = readFileSync(path.join(root, 'src/agent/index.ts'), 'utf8')
  const manager = readFileSync(path.join(root, 'src/main/browser-manager.ts'), 'utf8')

  assert.match(main, /void reconcileRestoredTabOwners\(\)\.catch/, 'startup never calls the reconciliation')
  assert.match(main, /const owners = await host\.liveTabOwners\(\)/, 'startup does not ask the live agent for its identities')
  assert.match(main, /entry\.value\.browser\.reconcileOwners\(live\)/, 'startup does not apply reconciliation to regular windows')
  assert.match(host, /this\.call\('tabOwners'/, 'the host has no live-identity RPC call')
  assert.match(agent, /message\.method === 'tabOwners'/, 'the agent process does not answer the live-identity RPC')
  assert.match(agent, /`agent:\$\{process\.pid\}`/, 'the agent answers with a guessed pid instead of its own process pid')
  assert.match(manager, /reconcileOwners\(live: ReadonlySet<string>\)/, 'the manager has no reconciliation entry point')
  assert.match(manager, /reconcileTabOwner\(record\.owner, record\.openedBy, live\)/, 'the manager does not use the pure owner rule')
  assert.match(manager, /!this\.liveOwners\.has\(origin\)/, 'hand-back does not verify that openedBy is still live')
  assert.match(main, /const next = await agent\?\.chatDelete\(id\)[\s\S]*await reconcileRestoredTabOwners\(\)/, 'chat deletion does not reconcile the tabs it orphaned')
  assert.match(main, /await reconcileRestoredTabOwners\(\)/, 'chat deletion or startup never awaits reconciliation')
})

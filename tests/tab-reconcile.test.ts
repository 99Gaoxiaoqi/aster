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
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { reconcileTabOwner, releaseTabOwner } from '../src/main/tab-reconcile.js'
import { ownerForAgent, ownerForChat, ownerForExternal } from '../src/main/tab-owner.js'

const live = new Set(['chat-a', 'agent:4242', 'external:live'])

test('deleted chat, stale agent pid and ended external session all become user', () => {
  const cases = [
    { name: 'deleted chat', owner: 'gone', openedBy: 'gone' },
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
  for (const owner of ['chat-a', 'agent:4242', 'external:live']) {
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

test('the write spelling and the live set are the same shared function', () => {
  const chatId = 'chat-a'
  assert.equal(ownerForChat(chatId), chatId)
  assert.equal(ownerForAgent(4242), 'agent:4242')
  assert.equal(ownerForExternal('live'), 'external:live')
  const live = new Set([ownerForChat(chatId), ownerForAgent(4242), ownerForExternal('live')])
  assert.equal(live.has(ownerForChat(chatId)), true)
  assert.equal(live.has(ownerForExternal('live')), true)
  assert.deepEqual(reconcileTabOwner(ownerForChat(chatId), undefined, live), {
    owner: ownerForChat(chatId),
    orphan: false,
    changed: false
  })
  assert.deepEqual(reconcileTabOwner(chatId, undefined, live), {
    owner: ownerForChat(chatId),
    orphan: false,
    changed: false
  })
})

/**
 * A supplement, not the contract.
 *
 * It matches three literal spellings on one line, so `'chat:' + id` or a new prefix walks past it - and
 * when the vocabulary function itself is mutated this test stays green, because it excludes
 * tab-owner.ts. What it buys is a red light for the next hand-written copy at a call site. The
 * contract is the function-level assertion above: the write side and the live set are the same
 * function, not two spellings that happen to agree.
 */
test('owner spellings are only built by the shared module', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the vocabulary scan')
  const walk = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) return walk(full)
      return /\.(?:ts|tsx)$/.test(entry.name) ? [full] : []
    })
  const offenders = walk(path.join(root, 'src'))
    .filter((file) => path.basename(file) !== 'tab-owner.ts')
    .filter((file) => /`chat:\$\{|`agent:\$\{process\.pid\}|owner:\s*chat\?\.id/.test(readFileSync(file, 'utf8')))
    .map((file) => path.relative(root, file))
  assert.deepEqual(offenders, [], 'an owner spelling is concatenated outside src/main/tab-owner.ts')
})

test('an orphan drops openedBy even when it names a live caller', () => {
  assert.deepEqual(reconcileTabOwner('gone', 'chat-a', live), {
    owner: 'user',
    orphan: true,
    changed: true
  })
})

test('a session release changes only the caller it names', () => {
  assert.deepEqual(releaseTabOwner('external:s1', 'external:s1', 'external:s1'), {
    owner: 'user',
    orphan: true,
    changed: true
  })
  assert.deepEqual(releaseTabOwner('chat:A', 'chat:A', 'external:s1'), {
    owner: 'chat:A',
    openedBy: 'chat:A',
    orphan: false,
    changed: false
  })
  assert.deepEqual(releaseTabOwner('user', undefined, 'external:s1'), {
    owner: 'user',
    orphan: false,
    changed: false
  })
})

test('a live owner with dead provenance keeps its owner and drops the hand-back path', () => {
  assert.deepEqual(reconcileTabOwner('chat-a', 'gone', live), {
    owner: 'chat-a',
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
  // The chat-delete handler may live in the composition root or in a family file under `src/main/ipc/`;
  // a reader that only knew `index.ts` would pass by finding nothing.
  const handlers = [main]
  for (const name of readdirSync(path.join(root, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) handlers.push(readFileSync(path.join(root, 'src/main/ipc', name), 'utf8'))
  }
  const handlerSource = handlers.join('\n')
  const host = readFileSync(path.join(root, 'src/main/agent-host.ts'), 'utf8')
  const agent = readFileSync(path.join(root, 'src/agent/index.ts'), 'utf8')
  const manager = readFileSync(path.join(root, 'src/main/browser-manager.ts'), 'utf8')
  const remoteServer = readFileSync(path.join(root, 'src/main/remote-server.ts'), 'utf8')

  assert.match(main, /void reconcileRestoredTabOwners\(\)\.catch/, 'startup never calls the reconciliation')
  assert.match(main, /const owners = await host\.liveTabOwners\(\)/, 'startup does not ask the live agent for its identities')
  assert.match(main, /entry\.value\.browser\.reconcileOwners\(live\)/, 'startup does not apply reconciliation to regular windows')
  assert.match(host, /this\.call\('tabOwners'/, 'the host has no live-identity RPC call')
  assert.match(agent, /message\.method === 'tabOwners'/, 'the agent process does not answer the live-identity RPC')
  assert.match(agent, /ownerForAgent\(process\.pid\)/, 'the agent answers with a guessed pid instead of its own process pid')
  assert.doesNotMatch(agent, /`agent:\$\{process\.pid\}`/, 'the agent still concatenates the agent owner prefix')
  assert.match(agent, /ownerForChat\(entry\.id\)/, 'the live chat set does not use the shared chat owner spelling')
  assert.doesNotMatch(agent, /map\(\(entry\) => entry\.id\)/, 'the live chat set bypasses the shared owner function')
  assert.match(manager, /reconcileOwners\(live: ReadonlySet<string>\)/, 'the manager has no reconciliation entry point')
  assert.match(manager, /reconcileTabOwner\(record\.owner, record\.openedBy, live\)/, 'the manager does not use the pure owner rule')
  assert.match(manager, /!this\.liveOwners\.has\(origin\)/, 'hand-back does not verify that openedBy is still live')
  assert.match(manager, /if \(record\.owner !== caller\) continue/, 'session release scans and clears owners it does not own')
  assert.match(manager, /releaseTabOwner\(record\.owner, record\.openedBy, caller\)/, 'session release does not use the targeted pure rule')
  assert.match(handlerSource, /const next = await (?:deps\.agent\(\)|agent)\?\.chatDelete\(id\)[\s\S]*await (?:deps\.)?reconcileRestoredTabOwners\(\)/, 'chat deletion does not reconcile the tabs it orphaned')
  assert.match(handlerSource, /await (?:deps\.)?reconcileRestoredTabOwners\(\)/, 'chat deletion or startup never awaits reconciliation')
  assert.match(main, /remote\?\.liveTabOwners\(\)/, 'the live set does not include live external sessions')
  assert.match(remoteServer, /ownerForExternal\(sessionId\)/, 'remote sessions do not use the shared external owner spelling')
})

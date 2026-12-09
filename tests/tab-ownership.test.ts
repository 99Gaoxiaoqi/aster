/**
 * @kind behavior
 *
 * Owner is a caller identity, not a display flag. A built-in conversation may read its own tabs and
 * the user's active tab; it may not read another conversation's tab. External callers wait for the
 * explicit grant path and are refused here.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { callerCanAccessTab, decideOpenAgentTab } from '../src/main/tab-ownership.js'

test('a conversation owns its own agent tabs', () => {
  assert.equal(callerCanAccessTab('chat:A', 'chat:A', 4, 2), true)
  assert.equal(callerCanAccessTab('chat:A', 'chat:B', 4, 2), false)
})

test('the user active tab is readable, but an inactive user tab is not', () => {
  assert.equal(callerCanAccessTab('chat:A', 'user', 4, 4), true)
  assert.equal(callerCanAccessTab('chat:A', 'user', 4, 2), false)
  assert.equal(callerCanAccessTab('chat:A', undefined, 4, 4), true, 'legacy owner means user')
  assert.equal(
    callerCanAccessTab('chat:A', 'user', 4, 4, 'chat:A'),
    false,
    'a tab taken over by the user is no longer readable by the agent that opened it'
  )
})

test('an external caller is denied even for an active tab', () => {
  assert.equal(callerCanAccessTab('external:codex', 'external:codex', 4, 4), false)
  assert.equal(callerCanAccessTab('external:codex', 'user', 4, 4), false)
})

test('the per-task limit counts by owner, not by the caller supplied group name', () => {
  const own = Array.from({ length: 20 }, () => ({ agent: true, owner: 'chat:A' }))
  assert.equal(decideOpenAgentTab('chat:A', own, 20, 24), 'owner-limit')
  const other = Array.from({ length: 20 }, () => ({ agent: true, owner: 'chat:B' }))
  assert.equal(decideOpenAgentTab('chat:A', other, 20, 24), 'ok')
  const all = Array.from({ length: 24 }, (_, index) => ({ agent: true, owner: `chat:${index}` }))
  assert.equal(decideOpenAgentTab('chat:new', all, 20, 24), 'total-limit')
})

test('the agent process sends its chat id as the owner and the host consumes it', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '')
  const agent = readFileSync(path.join(root, 'src/agent/index.ts'), 'utf8')
  const host = readFileSync(path.join(root, 'src/main/agent-host.ts'), 'utf8')
  assert.match(agent, /ownerForChat\(chat\.id\)/)
  assert.match(agent, /ownerForAgent\(process\.pid\)/)
  assert.match(host, /message\.owner \?\? this\.fallbackOwner/)
  assert.match(host, /ownerForAgent\(process\.pid\)/)
  assert.match(host, /runBrowserMethod\(message\.id, message\.method, message\.params, message\.owner/)
})

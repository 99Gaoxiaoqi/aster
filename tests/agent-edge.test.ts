/**
 * @kind regression
 *
 * What the page's edge says. A glow is a claim about who is driving a page; the wrong claim is not a
 * crash, it is a page that looks automated while the user is typing in it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { edgeToneFor, stepTargetOf, type AgentRunView } from '../src/shared/agent-visuals'

const idle: AgentRunView = { active: false, tabId: null, startedAt: 0, step: null }
const running = (tabId: number): AgentRunView => ({
  active: true,
  tabId,
  startedAt: 1,
  step: { tool: 'read_tab', target: 'https://example.com' }
})

test('a page the user took over never glows, even while the agent is elsewhere', () => {
  assert.equal(
    edgeToneFor({
      tab: { id: 4, agent: false, agentOwned: true },
      presence: { state: 'running' },
      run: running(4)
    }),
    null
  )
  assert.equal(
    edgeToneFor({
      tab: { id: 4, agent: false, agentOwned: false },
      presence: undefined,
      run: running(4)
    }),
    null
  )
})

test('waiting outranks working: the edge that asks for a person is the one they must see', () => {
  assert.equal(
    edgeToneFor({ tab: { id: 4, agent: true, agentOwned: true }, presence: { state: 'awaiting-input' }, run: running(4) }),
    'waiting'
  )
  assert.equal(
    edgeToneFor({ tab: { id: 4, agent: true, agentOwned: true }, presence: { state: 'running' }, run: idle }),
    'working'
  )
})

test('the agent tab it last acted in glows between calls; another tab does not', () => {
  assert.equal(edgeToneFor({ tab: { id: 4, agent: true, agentOwned: true }, presence: undefined, run: running(4) }), 'working')
  assert.equal(edgeToneFor({ tab: { id: 5, agent: true, agentOwned: true }, presence: undefined, run: running(4) }), null)
  assert.equal(edgeToneFor({ tab: { id: 4, agent: true, agentOwned: true }, presence: undefined, run: idle }), null)
})

test('a step target is a short value from the tool arguments, not the whole object', () => {
  assert.equal(stepTargetOf({ url: 'https://example.com/a' }), 'https://example.com/a')
  assert.equal(stepTargetOf({ query: ' prices ' }), 'prices')
  assert.equal(stepTargetOf({ name: 'Notes' }), 'Notes')
  assert.equal(stepTargetOf({ tabId: 7 }), '7')
  assert.equal(stepTargetOf({}), undefined)
  assert.equal(stepTargetOf(null), undefined)
  assert.equal(stepTargetOf({ url: 'x'.repeat(500) })?.length, 120)
})

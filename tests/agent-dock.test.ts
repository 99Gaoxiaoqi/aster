/**
 * @kind regression
 *
 * What the dock says and which buttons it offers. The wrong answer is always a believable one:
 * Take over on a page the user already holds, Stop on a page the agent is not on, or a Working pill
 * over a tab the agent merely touched ten minutes ago.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { dockStateFor, type AgentRunView } from '../src/shared/agent-visuals'
import { AgentRunTracker } from '../src/main/agent-run'

const idle: AgentRunView = { active: false, tabId: null, startedAt: 0, step: null }
const run = (tabId: number): AgentRunView => ({
  active: true,
  tabId,
  startedAt: 1,
  step: { tool: 'read_tab', target: 'https://example.com' }
})
const agentTab = { id: 4, title: 'Example', url: 'https://example.com', agent: true, agentOwned: true }

test('nothing is drawn when the page is covered or there is no page', () => {
  assert.equal(dockStateFor({ tab: agentTab, presence: { state: 'running' }, run: run(4), covered: true }), null)
  assert.equal(dockStateFor({ tab: null, presence: { state: 'running' }, run: run(4), covered: false }), null)
})

test('an agent tab at work offers Stop and Take over; only the agent may be stopped', () => {
  const state = dockStateFor({ tab: agentTab, presence: { state: 'running' }, run: run(4), covered: false })
  assert.ok(state)
  assert.equal(state.mode, 'working')
  assert.equal(state.own, true)
  assert.equal(state.canStop, true)
  assert.equal(state.canTakeOver, true)
  assert.equal(state.step?.tool, 'read_tab')
})

test('a user tab the agent is reading shows the step but offers no take-over', () => {
  const state = dockStateFor({
    tab: { id: 4, title: 'Example', url: 'https://example.com', agent: false, agentOwned: false },
    presence: { state: 'running' },
    run: run(4),
    covered: false
  })
  assert.ok(state)
  assert.equal(state.own, false)
  assert.equal(state.canStop, false)
  assert.equal(state.canTakeOver, false)
})

test('a pending question is the waiting state, and a tab the user holds offers Hand back instead', () => {
  const waiting = dockStateFor({ tab: agentTab, presence: { state: 'awaiting-input' }, run: run(4), covered: false })
  assert.equal(waiting?.mode, 'waiting')
  const driving = dockStateFor({
    tab: { ...agentTab, agent: false },
    presence: { state: 'taken-over' },
    run: idle,
    covered: false
  })
  assert.equal(driving?.mode, 'driving')
  assert.equal(driving?.canHandBack, true)
  assert.equal(driving?.canStop, false)
})

test('an idle agent leaves no dock, even on a tab it opened', () => {
  assert.equal(dockStateFor({ tab: agentTab, presence: undefined, run: idle, covered: false }), null)
})

test('between two calls the run keeps its last tab; the step does not move to another tab', () => {
  const state = dockStateFor({ tab: agentTab, presence: undefined, run: run(4), covered: false })
  assert.equal(state?.mode, 'working')
  const other = dockStateFor({
    tab: { id: 5, title: 'Other', url: 'https://other.example', agent: true, agentOwned: true },
    presence: undefined,
    run: run(4),
    covered: false
  })
  assert.equal(other, null)
})

test('the tracker begins blank, records the tab a tool names, and finishes', () => {
  const tracker = new AgentRunTracker()
  let changes = 0
  tracker.onChange = () => {
    changes += 1
  }
  assert.equal(tracker.view().active, false)
  tracker.begin(100)
  assert.equal(tracker.view().active, true)
  assert.equal(tracker.view().tabId, null)
  tracker.noteTool('read_tab', { tabId: 7, url: 'https://example.com/page' })
  assert.equal(tracker.view().tabId, 7)
  assert.equal(tracker.view().step?.tool, 'read_tab')
  assert.equal(tracker.view().step?.target, 'https://example.com/page')
  tracker.noteResult('open_tab', { id: 9, url: 'https://new.example' })
  assert.equal(tracker.view().tabId, 9)
  tracker.finish()
  assert.equal(tracker.view().active, false)
  assert.equal(tracker.view().step, null)
  assert.ok(changes >= 4)
})

test('a tool call outside a run changes nothing: a configured agent is not a working one', () => {
  const tracker = new AgentRunTracker()
  tracker.noteTool('read_tab', { tabId: 7 })
  assert.deepEqual(tracker.view(), { active: false, tabId: null, startedAt: 0, step: null })
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { tabIdOf } from '../src/main/tool-tab.js'
import { AGENT_EVENTS, next, type AgentEvent } from '../src/shared/agent-presence.js'

/**
 * The tool boundary is where a per-tab state can honestly start, so the rule that decides whether a call names a
 * tab is the whole input to that state. It is tested on its own because "which tab" is the one question a wrong
 * answer changes silently: the call still succeeds, and only the panel is wrong.
 */
test('a tool call names a tab only when it passes an integer id', () => {
  assert.equal(tabIdOf({ id: 7 }), 7)
  assert.equal(tabIdOf({ id: 0 }), 0)
})

test('every way of not naming a tab is null rather than a guess', () => {
  const inputs: unknown[] = [
    undefined,
    null,
    {},
    { id: '7' },
    { id: 7.5 },
    { id: Number.NaN },
    { tabId: 7 },
    7,
    'id:7'
  ]
  for (const input of inputs) assert.equal(tabIdOf(input), null, `expected null for ${JSON.stringify(input)}`)
})

test('the three events the boundary announces are events the table knows', () => {
  const announced: AgentEvent[] = ['task:start', 'task:finish', 'task:fail']
  for (const event of announced) assert.ok(AGENT_EVENTS.includes(event), `${event} is not in AGENT_EVENTS`)
})

test('the boundary cannot leave a tab running: start then finish, and start then fail, both leave it', () => {
  for (const ending of ['task:finish', 'task:fail'] as const) {
    const started = next('idle', 'task:start')
    assert.equal(started.ok, true)
    const ended = next(started.state, ending)
    assert.equal(ended.ok, true, `${ending} was refused after task:start`)
    assert.notEqual(ended.state, 'running', `${ending} left the tab running`)
  }
})
/**
 * @kind regression
 *
 * Helpers: the limits the panel promises, the concurrency it shows, and a stop that reaches one helper
 * without taking its siblings with it. None of these failures throw - a fourth helper silently starts,
 * or a stop appears to work while the helper keeps browsing.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MAX_SUBAGENT_TASKS,
  SUBAGENT_CONCURRENCY,
  helperWorkers,
  normalizeTasks,
  subagentsOf
} from '../src/shared/agent-subagents'
import { runSubagents, stopSubagent } from '../src/agent/subagents'

test('tasks are trimmed to four, and an entry without a prompt is not a helper', () => {
  const tasks = normalizeTasks([
    { name: 'A', prompt: 'find a' },
    { name: '', prompt: 'find b' },
    { name: 'C', prompt: '   ' },
    { name: 'D', prompt: 'find d' },
    { name: 'E', prompt: 'find e' },
    { name: 'F', prompt: 'find f' }
  ])
  assert.equal(tasks.length, MAX_SUBAGENT_TASKS)
  assert.equal(tasks[0]?.name, 'A')
  assert.equal(tasks[1]?.name, 'Helper 2')
  assert.deepEqual(tasks.map((task) => task.prompt), ['find a', 'find b', 'find d', 'find e'])
  assert.deepEqual(normalizeTasks('nope'), [])
})

test('three helpers at once whatever the count', () => {
  assert.equal(helperWorkers(0), 0)
  assert.equal(helperWorkers(1), 1)
  assert.equal(helperWorkers(4), SUBAGENT_CONCURRENCY)
})

test('helpers run in parallel under the cap and each reports its own finding', async () => {
  let active = 0
  let peak = 0
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const tasks = Array.from({ length: 6 }, (_, index) => ({ name: `H${index}`, prompt: `task ${index}` }))
  const outcome = await runSubagents({
    tasks,
    callId: 'call-1',
    systemPrompt: 'helper',
    tools: [],
    turn: async (turn) => {
      active += 1
      peak = Math.max(peak, active)
      // Release the first wave once all three are in: the peak is observed, not guessed from a sleep.
      if (active === SUBAGENT_CONCURRENCY) release()
      await gate
      active -= 1
      return { content: `Finding from ${turn.conversationId}`, toolCalls: [] }
    },
    execute: async () => ({}),
    onProgress: () => undefined
  })
  assert.equal(peak, SUBAGENT_CONCURRENCY, 'never more than the cap')
  assert.equal(outcome.subagents.filter((entry) => entry.status === 'done').length, 6)
  assert.match(outcome.text, /6 of 6 helpers finished/)
  assert.match(outcome.text, /Finding from subagent:call-1:0/)
})

test('stopping one helper leaves the other running to its answer', async () => {
  const tasks = [
    { name: 'Slow', prompt: 'wait' },
    { name: 'Fine', prompt: 'answer' }
  ]
  const { promise: bothStarted, resolve: started } = Promise.withResolvers<void>()
  let startedCount = 0
  const pending = runSubagents({
    tasks,
    callId: 'call-stop',
    systemPrompt: 'helper',
    tools: [],
    turn: (turn) => {
      startedCount += 1
      if (startedCount === 2) started()
      return new Promise((resolve) => {
        const finish = (): void =>
          resolve({ content: turn.conversationId.endsWith(':0') ? '' : 'fine', toolCalls: [] })
        if (turn.signal.aborted) finish()
        else turn.signal.addEventListener('abort', finish, { once: true })
        // The second helper answers on the next microtask; only the first waits for its stop.
        if (!turn.conversationId.endsWith(':0')) queueMicrotask(finish)
      })
    },
    execute: async () => ({}),
    onProgress: () => undefined
  })
  await bothStarted
  stopSubagent('call-stop', 0)
  const outcome = await pending
  assert.equal(outcome.subagents[0]?.status, 'stopped')
  assert.equal(outcome.subagents[1]?.status, 'done')
})

test('the parent signal stops every helper, and the call still answers', async () => {
  const controller = new AbortController()
  const pending = runSubagents({
    tasks: [
      { name: 'A', prompt: 'a' },
      { name: 'B', prompt: 'b' }
    ],
    callId: 'call-abort',
    signal: controller.signal,
    systemPrompt: 'helper',
    tools: [],
    turn: (turn) =>
      new Promise((resolve) => {
        const finish = (): void => resolve({ content: '', toolCalls: [] })
        if (turn.signal.aborted) finish()
        else turn.signal.addEventListener('abort', finish, { once: true })
      }),
    execute: async () => ({}),
    onProgress: () => undefined
  })
  controller.abort()
  const outcome = await pending
  assert.deepEqual(outcome.subagents.map((entry) => entry.status), ['stopped', 'stopped'])
})

test('the panel only reads a details value shaped like helpers', () => {
  assert.equal(subagentsOf(undefined), null)
  assert.equal(subagentsOf({ callId: 1, subagents: [] }), null)
  const parsed = subagentsOf({
    callId: 'c',
    subagents: [{ name: 'A', status: 'running', steps: 2, step: 'read_tab' }, { name: 'B', status: 'nope' }]
  })
  assert.ok(parsed)
  assert.equal(parsed.subagents.length, 1)
  assert.equal(parsed.subagents[0]?.name, 'A')
})

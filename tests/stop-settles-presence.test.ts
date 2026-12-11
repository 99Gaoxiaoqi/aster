/**
 * @kind regression
 *
 * A stopped round must not leave a tab saying "Working" forever.
 *
 * The reading that produced this file: in a real window, `download_video` ran 51.7 s with no media to find.
 * The person pressed stop at ~20 s, the tool eventually returned, and the tab still read "Working" for the
 * next 40 s and beyond. The mechanism is in the wiring, not the table: the tool call's promise is the only
 * thing that sends `task:finish` or `task:fail`, and a stopped round never resolves it.
 *
 * So the fix is a terminal event on the stop path. These tests hold both halves: which states are settled,
 * and that the two places which can stop a round actually do it, in the right order.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  AGENT_STATES,
  SETTLED_BY_STOP,
  SETTLE_EVENT_ON_STOP,
  next,
  shouldSettleAfterStop
} from '../src/shared/agent-presence.js'

const root = process.env.ASTER_REPO_ROOT ?? process.cwd()
const read = (relative: string): string => readFileSync(join(root, relative), 'utf8')

test('a stop settles work in progress and nothing else', () => {
  // Enumerated over every state, so a seventh state has to answer this question when it is added.
  const settled = AGENT_STATES.filter(shouldSettleAfterStop)
  assert.deepEqual(settled, ['running', 'awaiting-input'])
  assert.deepEqual([...SETTLED_BY_STOP], settled)
  // The two that must NOT be touched: an error is already final, and `done` is a result nobody has read.
  assert.equal(shouldSettleAfterStop('error'), false)
  assert.equal(shouldSettleAfterStop('done'), false)
  assert.equal(shouldSettleAfterStop('idle'), false)
  assert.equal(shouldSettleAfterStop('taken-over'), false)
})

test('the settling event is the table\'s own, and it lands on stopped from both states', () => {
  assert.equal(SETTLE_EVENT_ON_STOP, 'user:stop')
  for (const state of SETTLED_BY_STOP) {
    const result = next(state, SETTLE_EVENT_ON_STOP)
    assert.equal(result.ok, true, `${state} must accept the settle event`)
    assert.equal(result.state, 'stopped', `${state} must land on a terminal state a person can read`)
  }
  // A stop is not a reset: the reset is what a new chat does, and it goes back to ready.
  for (const state of SETTLED_BY_STOP) assert.equal(next(state, 'session:reset').state, 'idle')
  // The states a stop must not move: an error is final, and an unread result stays unread.
  assert.equal(next('error', SETTLE_EVENT_ON_STOP).ok, false)
  assert.equal(next('done', SETTLE_EVENT_ON_STOP).ok, false)
})

/**
 * The order the handler must keep: stop the round, then settle. Reversed, a tool call that is about to finish
 * would settle and then flip the tab back to "working" a moment later - the same lie, one second later.
 *
 * Written as a function over source text so the positive control below can hand it a reversed copy.
 */
export function stopHandlerProblems(indexSource: string): string[] {
  const handler = indexSource.match(/ipcMain\.handle\('aster:agent:stop',[\s\S]*?\n {2}\)/)
  if (!handler) return ['the stop handler is not where this check expects it']
  const body = handler[0]
  const problems: string[] = []
  const stopAt = body.indexOf('await agent?.stop()')
  const settleAt = body.indexOf('settlePresenceAfterStop')
  if (stopAt === -1) problems.push('the handler does not await the stop')
  if (settleAt === -1) problems.push('the handler never settles the tabs the stop left behind')
  if (stopAt !== -1 && settleAt !== -1 && settleAt < stopAt) problems.push('the handler settles before it stops')
  return problems
}

test('the stop channel settles after stopping', () => {
  assert.deepEqual(stopHandlerProblems(read('src/main/index.ts')), [])
})

// Positive control: the same check on a handler that settles first must report exactly that.
test('the check can see a handler that settles before it stops', () => {
  const source = read('src/main/index.ts')
  const handler = source.match(/ipcMain\.handle\('aster:agent:stop',[\s\S]*?\n {2}\)/)
  assert.ok(handler, 'the handler must exist for this control to mean anything')
  const reversed = handler[0]
    .replace('await agent?.stop()', 'const stopped = agent?.stop()')
    .replace('settlePresenceAfterStop()', 'settlePresenceAfterStop(), stopped')
  const problems = stopHandlerProblems(source.replace(handler[0], reversed))
  assert.deepEqual(problems, ['the handler does not await the stop'])
})

test('the manager settles with the shared decision, not with a second list of states', () => {
  const manager = read('src/main/browser-manager.ts')
  const start = manager.indexOf('settlePresenceAfterStop()')
  assert.notEqual(start, -1, 'the manager must answer a stop')
  const body = manager.slice(start, start + 600)
  assert.match(body, /shouldSettleAfterStop\(state\)/)
  assert.match(body, /SETTLE_EVENT_ON_STOP/)
  // A hard-coded pair here would drift from the table the moment a state is added.
  assert.doesNotMatch(body, /state !== 'running'/)
})

test('the router settles every regular window, not just the one in front', () => {
  const router = read('src/main/browser-router.ts')
  const start = router.indexOf('settlePresenceAfterStop(): number')
  assert.notEqual(start, -1, 'the router must be able to settle a stopped round')
  const body = router.slice(start, start + 400)
  assert.match(body, /this\.regular\(\)/)
})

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
import { readFileSync, readdirSync } from 'node:fs'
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

/**
 * The stop handler may live in the composition root or in one family file under `src/main/ipc/`.
 * Reading only `index.ts` would keep this green after an extraction by finding nothing to check,
 * which is the failure mode this file exists to prevent.
 */
const stopHandlerSource = (): string => {
  const sources = [read('src/main/index.ts')]
  for (const name of readdirSync(join(root, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) sources.push(read(`src/main/ipc/${name}`))
  }
  return sources.join('\n')
}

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
 * The two settles around the stop, in order. The first is what the person sees within a frame instead of waiting
 * out the child's shutdown; the second catches a tool call that started while that shutdown was landing. Dropping
 * either one is a different bug, so the answer names which one is missing rather than just "wrong order".
 *
 * Written as a function over source text so the positive controls below can hand it a broken copy.
 */
export function stopHandlerProblems(indexSource: string): string[] {
  const handler = indexSource.match(/ipcMain\.handle\('aster:agent:stop',[\s\S]*?\n {2}\)/)
  if (!handler) return ['the stop handler is not where this check expects it']
  const body = handler[0]
  const problems: string[] = []
  const stopAt = body.search(/await (?:deps\.agent\(\)|agent)\?\.stop\(\)/)
  if (stopAt === -1) problems.push('the handler does not await the stop')
  const settleBefore = body.indexOf('settlePresenceAfterStop')
  const settleAfter = stopAt === -1 ? -1 : body.indexOf('settlePresenceAfterStop', stopAt)
  if (settleBefore === -1 || (stopAt !== -1 && settleBefore > stopAt)) {
    problems.push("nothing settles before the stop, so the mark lags by the child's shutdown")
  }
  if (settleAfter === -1) {
    problems.push('nothing settles after the stop, so a call that started during shutdown is missed')
  }
  return problems
}

test('the stop channel settles on both sides of the stop', () => {
  assert.deepEqual(stopHandlerProblems(stopHandlerSource()), [])
})

// Positive control, first half: a handler that only settles after the stop lags by the child's shutdown.
test('the check can see a handler with no early settle', () => {
  const source = stopHandlerSource()
  const handler = source.match(/ipcMain\.handle\('aster:agent:stop',[\s\S]*?\n {2}\)/)
  assert.ok(handler, 'the handler must exist for this control to mean anything')
  const lateOnly = handler[0].replace(/const before = .*settlePresenceAfterStop\(\) \?\? 0/, 'const before = 0')
  const problems = stopHandlerProblems(source.replace(handler[0], lateOnly))
  assert.deepEqual(problems, ["nothing settles before the stop, so the mark lags by the child's shutdown"])
})

// Positive control, second half: a handler that only settles early misses a call that started during shutdown.
test('the check can see a handler with no late settle', () => {
  const source = stopHandlerSource()
  const handler = source.match(/ipcMain\.handle\('aster:agent:stop',[\s\S]*?\n {2}\)/)
  assert.ok(handler, 'the handler must exist for this control to mean anything')
  const earlyOnly = handler[0].replace(/const after = .*settlePresenceAfterStop\(\) \?\? 0/, 'const after = 0')
  const problems = stopHandlerProblems(source.replace(handler[0], earlyOnly))
  assert.deepEqual(problems, ['nothing settles after the stop, so a call that started during shutdown is missed'])
})

test('the presence module settles with the shared decision, and the manager still answers a stop', () => {
  // The body moved to `tab-presence.ts` in #178; reading the manager alone would find only a delegate
  // and pass for the wrong reason.
  const moduleSource = read('src/main/tab-presence.ts')
  const start = moduleSource.indexOf('settlePresenceAfterStop(): number')
  assert.notEqual(start, -1, 'the presence module must answer a stop')
  const body = moduleSource.slice(start, start + 600)
  assert.match(body, /shouldSettleAfterStop\(state\)/)
  assert.match(body, /SETTLE_EVENT_ON_STOP/)
  // A hard-coded pair here would drift from the table the moment a state is added.
  assert.doesNotMatch(body, /state !== 'running'/)
  const manager = read('src/main/browser-manager.ts')
  assert.match(manager, /\.presence\.settlePresenceAfterStop\(\)/, 'the manager must still answer a stop')
})

test('the router settles every regular window, not just the one in front', () => {
  const router = read('src/main/browser-router.ts')
  const start = router.indexOf('settlePresenceAfterStop(): number')
  assert.notEqual(start, -1, 'the router must be able to settle a stopped round')
  const body = router.slice(start, start + 400)
  assert.match(body, /this\.regular\(\)/)
})

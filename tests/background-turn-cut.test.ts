/**
 * @kind regression
 *
 * #196 cut A: the skill writer and the offer writer are wrappers over the shared background turn now, so
 * the entry point must not grow a third copy of the call that dispatches one. This was the cut's first red
 * assertion - it found 3 on `ff03666` and 1 after the move - and it also pins the shared module to exactly
 * one dispatch site, because a second one there would be the same copy under a new roof.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8')
const dispatches = (source: string): number => (source.match(/engine\.completeTurn\(/g) ?? []).length

test('the entry point has no direct completeTurn call: the conversation run uses the pi session', () => {
  // The conversation run is the SDK AgentSession now; background turns remain the only direct caller.
  assert.equal(dispatches(read('src/agent/index.ts')), 0, 'the entry point must not dispatch a model round itself')
  assert.equal(dispatches(read('src/agent/background-turn.ts')), 1, 'the background turns share one dispatch')
})

/**
 * @kind regression
 *
 * #203 moved the exclusivity claim from `agent/index.ts` into `session-owner.ts`. The rule itself
 * (`exclusiveWorkConflict`) was already pure and tested, so what these cases pin is the part that had
 * never been tested anywhere: the *holding*. A claim must shut the gate for every action, a release must
 * clear only the claim it names, and a Stop that is still waiting must keep the gate shut after the
 * status word already says `idle`.
 *
 * The narrowest of these - "release only clears its own" - was three hand-written `=== action` checks in
 * `index.ts` before the move. If it were dropped, nothing else in the suite would redden: a stray release
 * would simply open the gate early, and the next action would start beside a write that is still running.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { ExclusiveAction } from '../src/agent/skill-write-gate'
import {
  beginStopWait,
  claimExclusive,
  endStopWait,
  exclusiveConflict,
  exclusivityState,
  releaseExclusive,
  withExclusive
} from '../src/agent/session-owner'
import { session } from '../src/agent/session-state'

const ACTIONS: readonly ExclusiveAction[] = ['skill-write', 'skill-edit', 'skill-undo', 'switch-chat']

/** The sentence `skill-write-gate.ts` owns; these cases only check that the door passes it through. */
const REFUSAL: Record<ExclusiveAction, string> = {
  'skill-write': 'Stop the current reply before writing a skill.',
  'skill-edit': 'Stop the current reply before editing a skill.',
  'skill-undo': 'Stop the current reply before undoing a skill.',
  'switch-chat': 'Stop the current run before switching chats.'
}

/** Every case leaves the shared session as it found it: idle, no stop wait, no claim. */
const reset = (): void => {
  session.status = 'idle'
  endStopWait()
  for (const action of ACTIONS) releaseExclusive(action)
}

test('a claim shuts the gate for every action, and the refusal names the action that was asked for', () => {
  try {
    for (const held of ACTIONS) {
      for (const asked of ACTIONS) {
        reset()
        claimExclusive(held)
        assert.equal(exclusivityState().busy, true, `${held} must be visible as busy`)
        assert.equal(exclusiveConflict(asked), REFUSAL[asked])
        // The refusal is synchronous inside claim: by the time it throws, nothing was written.
        assert.throws(
          () => claimExclusive(asked),
          (error: Error) => error.message === REFUSAL[asked],
          `${asked} must be refused with the rule's own sentence`
        )
        // A refused claim must not disturb the holder, and the holder must still own the gate.
        assert.equal(exclusivityState().busy, true, `${asked} was refused, so ${held} still holds the gate`)
        if (asked !== held) {
          releaseExclusive(asked)
          assert.equal(exclusivityState().busy, true, 'a release naming another action must not clear the holder')
        }
        releaseExclusive(held)
        assert.equal(exclusivityState().busy, false)
      }
    }
  } finally {
    reset()
  }
})

test('a release clears only the claim it names', () => {
  try {
    claimExclusive('skill-write')
    releaseExclusive('skill-edit')
    assert.equal(exclusivityState().busy, true, 'skill-edit never held the gate, so releasing it changes nothing')
    // Still shut: asserted through the door rather than by reading the field.
    assert.throws(() => claimExclusive('skill-edit'), /Stop the current reply before editing a skill\./)
    releaseExclusive('skill-write')
    assert.equal(exclusivityState().busy, false, 'the owner can release what it took')
  } finally {
    reset()
  }
})

test('withExclusive holds the gate across the await and releases it on success and on failure', async () => {
  try {
    let sawBusyInside = false
    await withExclusive('skill-edit', async () => {
      sawBusyInside = exclusivityState().busy === true
      await new Promise((resolve) => setTimeout(resolve, 0))
      assert.equal(exclusivityState().busy, true, 'the claim must outlive the first await')
    })
    assert.equal(sawBusyInside, true, 'the gate is closed before the body runs')
    assert.equal(exclusivityState().busy, false)

    await assert.rejects(
      withExclusive('skill-undo', async () => {
        throw new Error('undo failed')
      }),
      /undo failed/
    )
    assert.equal(exclusivityState().busy, false, 'a failing body still releases the claim')
  } finally {
    reset()
  }
})

test('#236: while a run is starting or running only non-switch actions are refused; switch-chat stays open unless busy', () => {
  try {
    for (const status of ['starting', 'running'] as const) {
      session.status = status
      for (const action of ACTIONS) {
        assert.equal(
          exclusiveConflict(action),
          action === 'switch-chat' ? null : REFUSAL[action],
          `${status} / ${action}`
        )
      }
    }
    for (const status of ['idle', 'error'] as const) {
      session.status = status
      for (const action of ACTIONS) assert.equal(exclusiveConflict(action), null, `${status} / ${action}`)
    }
  } finally {
    reset()
  }
})

test('a stop that is still waiting keeps the gate shut after the status says idle', () => {
  try {
    session.status = 'idle'
    beginStopWait()
    assert.equal(exclusiveConflict('skill-write'), 'Stop the current reply before writing a skill.')
    endStopWait()
    assert.equal(exclusiveConflict('skill-write'), null)
  } finally {
    reset()
  }
})

/**
 * @kind regression
 *
 * Two things that would otherwise let an empty recording become a skill file that looks fine and does
 * nothing when it is run:
 *
 *   - the renderer can be handed a step list that never received the recording's steps (a caller that
 *     started the session some other way), and used to render it anyway;
 *   - the main process's save door accepted any content it was given, so that renderer - or any future
 *     caller - could write it.
 *
 * The refusal has to distinguish "a hand-written skill" (no replay block: save it as written) from "a
 * recording that lost its steps" (a replay block with nothing in it: refuse). `recordedStepCount` is
 * that distinction, and it is what both sides now ask.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { recordedStepCount, renderSkill } from '../src/main/skill-recorder.js'
import { renderSteps } from '../src/renderer/src/skill-recording.js'

const recorded = (steps: unknown[]): string => renderSteps('demo', steps)

test('a recording with no steps cannot be rendered into a skill file', () => {
  assert.throws(() => renderSteps('demo', []), /no steps/)
  // The main process's renderer already refused this; the two must not disagree.
  assert.throws(() => renderSkill({ name: 'demo', steps: [] }), /no steps/)
})

test('a file with a replay block and nothing in it is refused at the door', () => {
  // `renderSteps` now throws, so the empty shape is written out by hand the way a stale renderer did:
  // this is the exact file a mixed entry point produced before the guard (Steps empty, Replay `[]`).
  const stale = ['# demo', '', '## Steps', '', '## Replay', '', '```json', '[]', '```', ''].join('\n')
  assert.equal(recordedStepCount(stale), 0)
})

test('a hand-written skill has no replay block, and is not mistaken for an empty one', () => {
  const handWritten = '# Deploy notes\n\nRun the migration first.\n'
  assert.equal(recordedStepCount(handWritten), null)
  // A Replay heading with no fence is unreadable rather than empty: the door lets it through, because
  // refusing a file we cannot parse would block edits by hand.
  assert.equal(recordedStepCount('# demo\n\n## Replay\n\nsee the notes above\n'), null)
})

test('a real recording counts its steps, in the renderer and in main', () => {
  const steps = [{ action: 'go', url: 'https://example.com/' }, { action: 'click', target: { tag: 'button' } }]
  const file = recorded(steps)
  assert.equal(recordedStepCount(file), 2)
  assert.equal(recordedStepCount(renderSkill({ name: 'demo', steps: [{ action: 'go', url: 'https://example.com/' }] })), 1)
})

/**
 * @kind regression
 *
 * Undo on a saved-skill card. The bug this pins: editing a card updated `card.content`, and Undo then
 * compared the file to that value and "restored" it - overwriting the edit it was supposed to undo,
 * or deleting a created file whose content it had just changed. Undo restores the snapshot; the
 * comparison only detects changes the card did not make.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { planSkillUndo, type SkillUndoCard } from '../src/agent/skill-undo'

const created = (over: Partial<SkillUndoCard> = {}): SkillUndoCard => ({
  action: 'created',
  name: 'summary',
  content: '# saved\n',
  previous: null,
  ...over
})

const updated = (over: Partial<SkillUndoCard> = {}): SkillUndoCard => ({
  action: 'updated',
  name: 'summary',
  content: '# new\n',
  previous: '# old\n',
  ...over
})

test('a created skill is deleted, and the file is compared to what the card last wrote', () => {
  assert.deepEqual(planSkillUndo(created(), '# saved\n'), { kind: 'delete' })
  assert.deepEqual(planSkillUndo(created({ content: '# edited\n' }), '# edited\n'), { kind: 'delete' })
})

test('an updated skill is restored to its snapshot, never written back to the card text', () => {
  assert.deepEqual(planSkillUndo(updated(), '# new\n'), { kind: 'restore', content: '# old\n' })
  assert.deepEqual(
    planSkillUndo(updated({ content: '# edited\n' }), '# edited\n'),
    { kind: 'restore', content: '# old\n' },
    'the card edit is what Undo undoes; the snapshot is the target'
  )
})

test('a file changed after the card last wrote it is refused, because that edit is not the card\'s', () => {
  assert.deepEqual(planSkillUndo(updated(), '# someone else\n'), { kind: 'refused', reason: 'changed' })
  assert.deepEqual(planSkillUndo(created(), '# someone else\n'), { kind: 'refused', reason: 'changed' })
})

test('a deleted created file is already undone; a missing updated file is an error, not a success', () => {
  assert.deepEqual(planSkillUndo(created(), null), { kind: 'already-absent' })
  assert.deepEqual(planSkillUndo(updated(), null), { kind: 'refused', reason: 'missing' })
})

test('an updated card without a snapshot cannot claim to restore anything', () => {
  assert.deepEqual(planSkillUndo(updated({ previous: null }), '# new\n'), { kind: 'refused', reason: 'no-snapshot' })
})

test('an already-undone card is a no-op', () => {
  assert.deepEqual(planSkillUndo(created({ undone: true }), '# saved\n'), { kind: 'already-undone' })
})

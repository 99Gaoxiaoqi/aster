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

import { normalizeSkillText, planSkillUndo, savedSkillCard, type SkillUndoCard } from '../src/agent/skill-undo'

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

test('a trailing newline or CRLF is not a foreign edit', () => {
  assert.deepEqual(
    planSkillUndo(updated({ content: '# new' }), '# new\n'),
    { kind: 'restore', content: '# old\n' },
    'the file on disk has the newline saveSkillFile adds'
  )
  assert.deepEqual(
    planSkillUndo(updated({ content: '# new\r\n' }), '# new\n'),
    { kind: 'restore', content: '# old\n' },
    'line endings do not make the card stale'
  )
  assert.deepEqual(
    planSkillUndo(updated({ content: '# new\n\n\n' }), '# new'),
    { kind: 'restore', content: '# old\n' },
    'extra trailing blank lines are not content'
  )
})

test('a save onto an existing suggestion name is an update with a snapshot, not a creation', () => {
  const card = savedSkillCard('existing-skill', '# old skill\n', '# new skill\n')
  assert.deepEqual(card, {
    action: 'updated',
    name: 'existing-skill',
    content: '# new skill\n',
    previous: '# old skill\n'
  })
  assert.deepEqual(planSkillUndo(card, '# new skill\n'), { kind: 'restore', content: '# old skill\n' })
})

test('a save onto an empty name is a creation with no snapshot', () => {
  assert.deepEqual(savedSkillCard('fresh', null, '# new\n'), {
    action: 'created',
    name: 'fresh',
    content: '# new\n',
    previous: null
  })
})

test('normalisation only removes line-ending and trailing-whitespace differences', () => {
  assert.equal(normalizeSkillText('# a\r\n'), '# a')
  assert.equal(normalizeSkillText('# a\n\n'), '# a')
  assert.notEqual(normalizeSkillText('# a'), normalizeSkillText('# b'))
})

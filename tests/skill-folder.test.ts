/**
 * @kind regression
 *
 * Which folder a saved skill goes into. The bug this pins: a second invitation for a *different* request
 * produced the same skill name, the writer saw the collision and treated it as "replace", and two tasks ended
 * up in one skill whose name still described the first. Nothing told the person their earlier content was
 * overwritten.
 *
 * The model is already told how to ask for a replacement - put the existing skill's exact name in `replaces`,
 * otherwise leave it empty - so the fix is to stop inventing a `replaces` it never wrote. A collision with a
 * folder the model did not name is a new skill, and `unusedSkillId` already names those.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { planSkillFolder } from '../src/agent/skill-folder'

/** The slug rule the writer uses; the real one is shared with the suggestion list. */
const slug = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

test('a declared replacement writes into that skill', () => {
  assert.deepEqual(planSkillFolder({ declared: 'summary', name: 'Summary v2', existing: ['summary', 'other'] }, slug), {
    id: 'summary',
    mode: 'replace'
  })
})

test('an undeclared name that collides becomes a second skill, not an overwrite', () => {
  // The case Aster_test hit: two different requests, the model reusing the first title.
  assert.deepEqual(planSkillFolder({ declared: '', name: 'Summary', existing: ['summary'] }, slug), {
    id: 'summary-2',
    mode: 'create',
    renamed: true
  })
  assert.deepEqual(planSkillFolder({ declared: '', name: 'Summary', existing: ['summary', 'summary-2'] }, slug), {
    id: 'summary-3',
    mode: 'create',
    renamed: true
  })
})

test('no collision means no suffix, and no note to show', () => {
  assert.deepEqual(planSkillFolder({ declared: '', name: 'Summary', existing: ['other'] }, slug), {
    id: 'summary',
    mode: 'create',
    renamed: false
  })
})

test('a declared name that is not on disk is a new skill - a model cannot reach a folder by guessing', () => {
  assert.deepEqual(planSkillFolder({ declared: 'some-other-skill', name: 'Summary', existing: ['summary'] }, slug), {
    id: 'summary-2',
    mode: 'create',
    renamed: true
  })
})

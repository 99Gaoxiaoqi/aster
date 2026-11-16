/**
 * @kind regression
 *
 * Ordering, filtering and the save button's rules for the skills panel. The list comes from a folder
 * that other tools and the agent itself write to, so "the order on disk" is whatever happened last.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { filterSkills, saveState, sortSkills } from '../src/renderer/src/skills-list.js'
import type { SkillRow } from '../src/renderer/src/skills-list.js'

const skill = (name: string, updatedAt: number, file = 'D:/skills/' + name + '/SKILL.md'): SkillRow => ({
  name,
  file,
  updatedAt
})

test('newest first, because the skill someone just edited is the one they opened the panel for', () => {
  const sorted = sortSkills([skill('old', 100), skill('new', 300), skill('mid', 200)])
  assert.deepEqual(sorted.map((row) => row.name), ['new', 'mid', 'old'])
})

test('equal timestamps fall back to name, so two reads of the same folder do not reorder', () => {
  const sorted = sortSkills([skill('b', 100), skill('a', 100)])
  assert.deepEqual(sorted.map((row) => row.name), ['a', 'b'])
})

test('sorting does not mutate the array it was given', () => {
  const rows = [skill('b', 1), skill('a', 2)]
  const sorted = sortSkills(rows)
  assert.deepEqual(rows.map((row) => row.name), ['b', 'a'])
  assert.notEqual(sorted, rows)
})

test('the filter matches the path as well as the name', () => {
  const rows = [skill('build', 1, 'D:/skills/build/SKILL.md'), skill('deploy', 2, 'D:/skills/build-deploy/SKILL.md')]
  // Both contain "build" in the path; a name-only filter would return one.
  assert.equal(filterSkills(rows, 'build').length, 2)
  assert.deepEqual(filterSkills(rows, 'deploy').map((row) => row.name), ['deploy'])
})

test('an empty query returns everything, and a query of spaces is empty', () => {
  const rows = [skill('a', 1), skill('b', 2)]
  assert.equal(filterSkills(rows, '').length, 2)
  assert.equal(filterSkills(rows, '   ').length, 2)
})

test('the save button says why it is disabled instead of failing on click', () => {
  assert.deepEqual(saveState(null, 'x', null), { canSave: false, reason: 'no-selection' })
  assert.deepEqual(saveState(skill('a', 1), '   ', null), { canSave: false, reason: 'empty' })
  assert.deepEqual(saveState(skill('a', 1), 'same', 'same'), { canSave: false, reason: 'unchanged' })
  assert.equal(saveState(skill('a', 1), 'new', 'same').canSave, true)
})

test('a file that reads back empty is not "unchanged", it is unsaveable', () => {
  // An empty file legitimately reads as '', so the two rules must not collapse into one: the button is
  // off because the content is empty, not because nothing changed.
  assert.deepEqual(saveState(skill('a', 1), '', ''), { canSave: false, reason: 'empty' })
})

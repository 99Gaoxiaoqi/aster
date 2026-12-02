/**
 * @kind regression
 *
 * The group list is repaired, not trusted: it can come from an old session file, a hand-edited one, or a
 * future build. The rule these tests pin is that a group with a bad colour or an empty name survives
 * (repairing a cosmetic field), while an entry with no id is dropped (nothing can refer to it).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_GROUP_COLOR,
  GROUP_COLORS,
  GROUP_NAME_MAX,
  UNNAMED_GROUP,
  groupColorCss,
  isGroupColor,
  normalizeGroupName,
  recolorGroup,
  removeGroup,
  renameGroup,
  sanitizeGroups,
  setGroupCollapsed
} from '../src/shared/user-groups'

const group = (id: string, over: Partial<{ name: string; color: string; collapsed: boolean }> = {}) => ({
  id,
  name: id,
  color: 'sky',
  collapsed: false,
  ...over
})

test('the palette ids are distinct and every one has a css token', () => {
  const ids = GROUP_COLORS.map((entry) => entry.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.equal(groupColorCss(id), `var(--group-${id})`)
})

test('an unknown colour paints the default and is not persisted as itself', () => {
  assert.equal(isGroupColor('chartreuse'), false)
  assert.equal(groupColorCss('chartreuse'), `var(--group-${DEFAULT_GROUP_COLOR})`)
  const [repaired] = sanitizeGroups([group('g1', { color: 'chartreuse' })])
  assert.equal(repaired?.color, DEFAULT_GROUP_COLOR)
})

test('a group with no id is dropped; a duplicate id keeps the first', () => {
  const groups = sanitizeGroups([
    { name: 'no id' },
    group('g1', { name: 'first' }),
    group('g1', { name: 'second' }),
    { id: '   ', name: 'blank id' }
  ])
  assert.deepEqual(groups.map((entry) => entry.id), ['g1'])
  assert.equal(groups[0]?.name, 'first')
})

test('a readable group with an empty name or bad fields is repaired, not deleted', () => {
  const [empty] = sanitizeGroups([group('g1', { name: '   ' })])
  assert.equal(empty?.name, UNNAMED_GROUP)
  const [collapsed] = sanitizeGroups([{ id: 'g2', name: 'Work', collapsed: 'yes' }])
  assert.equal(collapsed?.collapsed, false, 'a truthy string is not the boolean true')
  assert.equal(collapsed?.color, DEFAULT_GROUP_COLOR)
})

test('a non-array is an empty list, because a corrupt group table must not hide the tabs', () => {
  assert.deepEqual(sanitizeGroups(null), [])
  assert.deepEqual(sanitizeGroups({}), [])
  assert.deepEqual(sanitizeGroups('g1'), [])
})

test('names are trimmed, whitespace-collapsed and capped', () => {
  assert.equal(normalizeGroupName('  Work   stuff  '), 'Work stuff')
  assert.equal(normalizeGroupName('x'.repeat(GROUP_NAME_MAX + 20)).length, GROUP_NAME_MAX)
  assert.equal(normalizeGroupName('   '), '')
})

test('rename keeps the old name when the new one is blank, and does not mutate the input', () => {
  const groups = [group('g1', { name: 'Old' })]
  assert.equal(renameGroup(groups, 'g1', '   ')[0]?.name, 'Old')
  assert.equal(renameGroup(groups, 'g1', ' New ')[0]?.name, 'New')
  assert.equal(groups[0]?.name, 'Old', 'the input array was mutated')
})

test('recolour validates, collapse is explicit, and remove drops only the named group', () => {
  const groups = [group('g1'), group('g2')]
  assert.equal(recolorGroup(groups, 'g1', 'rose')[0]?.color, 'rose')
  assert.equal(recolorGroup(groups, 'g1', 'nope')[0]?.color, DEFAULT_GROUP_COLOR)
  assert.equal(setGroupCollapsed(groups, 'g1', true)[0]?.collapsed, true)
  assert.deepEqual(removeGroup(groups, 'g1').map((entry) => entry.id), ['g2'])
})

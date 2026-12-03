/**
 * @kind regression
 *
 * The market index is external input. These tests pin the boundary questions: what a usable entry is,
 * what a version comparison means, and when an installed copy may be overwritten without asking.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  compareVersions,
  isMarketId,
  marketEntryState,
  marketMatches,
  parseMarketIndex
} from '../src/shared/skill-market.js'

const entry = (over: Record<string, unknown> = {}) => ({
  id: 'daily-digest',
  name: 'Daily digest',
  description: 'Summarise the front page',
  version: '1.0.0',
  instructions: '# Daily digest\n\nRead the page.',
  ...over
})

test('a well-formed index parses, and a bare array is accepted', () => {
  const parsed = parseMarketIndex({ version: 1, skills: [entry({ sites: ['https://www.example.com/a'] })] })
  assert.equal(parsed.problems.length, 0)
  assert.equal(parsed.skills.length, 1)
  assert.deepEqual(parsed.skills[0]?.sites, ['example.com'])
  assert.equal(parseMarketIndex([entry()]).skills.length, 1)
})

test('broken entries are dropped one by one, with a reason, and the rest survive', () => {
  const parsed = parseMarketIndex({
    skills: [
      entry({ instructions: '' }),
      { name: 'No body', instructions: '' },
      entry({ id: 'kept' })
    ]
  })
  assert.equal(parsed.skills.length, 1)
  assert.equal(parsed.skills[0]?.id, 'kept')
  assert.equal(parsed.problems.length, 2)
})

test('duplicate ids keep the first and say so', () => {
  const parsed = parseMarketIndex({ skills: [entry(), entry({ name: 'Second' })] })
  assert.equal(parsed.skills.length, 1)
  assert.equal(parsed.skills[0]?.name, 'Daily digest')
  assert.match(parsed.problems.join(' '), /duplicate/)
})

test('versions compare numerically, and a missing segment is zero', () => {
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1)
  assert.equal(compareVersions('1.2', '1.2.0'), 0)
  assert.equal(compareVersions('0.9', '1'), -1)
  assert.equal(compareVersions('2.0.0', '2.0.1'), -1)
})

test('an edited install needs confirmation; an untouched one updates', () => {
  assert.equal(marketEntryState({ installed: false, localVersion: '', marketVersion: '1', modified: false }), 'add')
  assert.equal(marketEntryState({ installed: true, localVersion: '1.0', marketVersion: '1.0', modified: false }), 'added')
  assert.equal(marketEntryState({ installed: true, localVersion: '1.0', marketVersion: '1.1', modified: false }), 'update')
  assert.equal(marketEntryState({ installed: true, localVersion: '1.0', marketVersion: '1.1', modified: true }), 'confirm')
  // A market copy older than the local one is not a downgrade prompt.
  assert.equal(marketEntryState({ installed: true, localVersion: '2.0', marketVersion: '1.9', modified: false }), 'added')
})

test('search matches every typed word across name, description, sites and id', () => {
  const skill = { id: 'daily-digest', name: 'Daily digest', description: 'Front page summary', sites: ['news.example'] }
  assert.equal(marketMatches(skill, 'daily'), true)
  assert.equal(marketMatches(skill, 'daily example'), true)
  assert.equal(marketMatches(skill, 'daily sports'), false)
  assert.equal(marketMatches(skill, ''), true)
})

test('ids may not escape the skills folder', () => {
  assert.equal(isMarketId('daily-digest'), true)
  assert.equal(isMarketId('../evil'), false)
  assert.equal(isMarketId('.hidden'), false)
  assert.equal(isMarketId('a/b'), false)
})

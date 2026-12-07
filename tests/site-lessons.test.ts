/**
 * @kind regression
 *
 * The "what the agent knows about sites" list: its whole job is to show learned notes and nothing else.
 * A hand-written skill that merely names a site belongs in My skills; listing it here would claim the
 * agent learned something it did not.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { siteLessons } from '../src/main/site-lessons.js'

const skill = (
  name: string,
  sites: string[],
  updatedAt: number,
  description = ''
): { name: string; file: string; updatedAt: number; description: string; sites: string[] } => ({
  name,
  file: `${name}/SKILL.md`,
  updatedAt,
  description,
  sites
})

test('a site with no teaching runs is not a lesson, even when a skill names it', () => {
  const rows = siteLessons([skill('my-github-notes', ['github.com'], 5)], {})
  assert.deepEqual(rows, [])
})

test('a taught host is listed with the runs that taught it', () => {
  const rows = siteLessons(
    [skill('github.com', ['github.com'], 200, 'How github.com works')],
    { 'github.com': 3 }
  )
  assert.deepEqual(rows, [
    { name: 'github.com', file: 'github.com/SKILL.md', host: 'github.com', runs: 3, updatedAt: 200, description: 'How github.com works' }
  ])
})

test('subdomains a skill covers count towards the same row', () => {
  const rows = siteLessons([skill('github.com', ['github.com'], 10)], { 'github.com': 2, 'gist.github.com': 1 })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.runs, 3)
  assert.equal(rows[0]?.host, 'github.com')
})

test('rows are newest first, because the notes just rewritten are the ones worth reading', () => {
  const rows = siteLessons(
    [skill('old.example', ['old.example'], 100), skill('new.example', ['new.example'], 900)],
    { 'old.example': 1, 'new.example': 2 }
  )
  assert.deepEqual(rows.map((row) => row.name), ['new.example', 'old.example'])
})

test('a zero or negative count is not evidence', () => {
  const rows = siteLessons([skill('example.com', ['example.com'], 1)], { 'example.com': 0 })
  assert.deepEqual(rows, [])
})

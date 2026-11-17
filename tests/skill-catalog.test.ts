/**
 * @kind regression
 *
 * What the model is told about saved skills. The interesting cases are the ones a prompt usually gets
 * wrong: an empty folder (say nothing), a skill whose file starts with a heading (do not repeat the
 * name), and more skills than fit (say how many are hidden, and name the tool that lists them).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { CATALOG_LIMIT, buildSkillCatalog, summarizeSkill } from '../src/agent/skill-catalog.js'

test('an empty catalog produces an empty string, not a paragraph about being empty', () => {
  assert.equal(buildSkillCatalog([]), '')
  // A name of spaces is not a skill either.
  assert.equal(buildSkillCatalog([{ name: '   ', summary: 'x' }]), '')
})

test('skills are listed one per line with their summary', () => {
  const block = buildSkillCatalog([
    { name: 'deploy', summary: 'ship the site' },
    { name: 'triage', summary: 'sort the inbox' }
  ])
  assert.match(block, /- deploy: ship the site/)
  assert.match(block, /- triage: sort the inbox/)
})

test('a skill with no summary is still named, because the name is what the model calls read_skill with', () => {
  const block = buildSkillCatalog([{ name: 'deploy', summary: '   ' }])
  assert.match(block, /^- deploy$/m)
})

test('past the limit, the block says how many are hidden and which tool lists them', () => {
  const many = Array.from({ length: CATALOG_LIMIT + 3 }, (_, index) => ({ name: 'skill' + index, summary: '' }))
  const block = buildSkillCatalog(many)
  assert.equal((block.match(/^- skill/mg) ?? []).length, CATALOG_LIMIT, 'the block listed the wrong number')
  assert.match(block, /3 more not listed/, 'the hidden count is wrong or missing')
  assert.match(block, /list_skills/, 'it did not say which tool shows the rest')
})

test('two skills with the same name are listed once, since Windows filenames differ only by case', () => {
  const block = buildSkillCatalog([
    { name: 'deploy', summary: 'first' },
    { name: 'Deploy', summary: 'second' }
  ])
  assert.equal((block.match(/^- deploy/gim) ?? []).length, 1, 'the same skill was paid for twice')
  assert.match(block, /first/, 'the first entry should be the one kept')
})

test('a limit of zero says nothing at all rather than naming what it withheld', () => {
  assert.equal(buildSkillCatalog([{ name: 'deploy', summary: 'x' }], 0), '')
  assert.equal(buildSkillCatalog([{ name: 'deploy', summary: 'x' }], Number.NaN), '')
})

test('exactly at the limit nothing is claimed to be hidden', () => {
  const exact = Array.from({ length: CATALOG_LIMIT }, (_, index) => ({ name: 'skill' + index, summary: '' }))
  assert.doesNotMatch(buildSkillCatalog(exact), /more not listed/)
})

test('the summary skips a heading, because the heading is the skill name again', () => {
  assert.equal(summarizeSkill('# deploy\n\nShips the site to production.'), 'Ships the site to production.')
})

test('the summary skips fences and blank lines, and strips light markdown', () => {
  assert.equal(summarizeSkill('\n\n```\ncode\n```\n**Bold** start with `confidence`.'), 'Bold start with confidence.')
})

test('a long summary is truncated with an ellipsis rather than silently cut', () => {
  const summary = summarizeSkill('x'.repeat(200), 20)
  assert.equal(summary.length, 20)
  assert.ok(summary.endsWith('…'), 'a truncation without an ellipsis reads as a complete sentence')
})

test('a file with nothing but headings and blanks summarises to nothing', () => {
  assert.equal(summarizeSkill('# title\n\n## section\n\n'), '')
})

/**
 * @kind behavior
 *
 * References are the only thing that lets a second call name an element, so their death rules are the
 * difference between "clicked what I saw" and "clicked where it used to be". Four ways to die, four
 * sentences: a single "stale" would tell the model nothing about what to do next.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { REF_PATTERN, RefBook, refProblemMessage } from '../src/main/interaction/refs.js'

test('a new observe starts a new generation and kills every older reference', () => {
  const book = new RefBook()
  const first = book.begin()
  book.remember(first, 'r3', 'Search')
  assert.equal(book.check({ ref: 'r3', generation: first, name: 'Search' }, { present: true, name: 'Search' }).ok, true)
  const second = book.begin()
  assert.notEqual(second, first)
  assert.deepEqual(book.check({ ref: 'r3', generation: first, name: 'Search' }, { present: true, name: 'Search' }), {
    ok: false,
    problem: 'generation'
  })
  // A reference is never reused across generations, so an old number cannot quietly address a new element.
  assert.equal(book.nameOf('r3'), undefined)
})

test('removal and a changed name are different refusals, and neither retargets', () => {
  const book = new RefBook()
  const generation = book.begin()
  book.remember(generation, 'r9', 'Delete account')
  assert.equal(book.check({ ref: 'r9', generation, name: 'Delete account' }, { present: false, name: '' }).problem, 'removed')
  const moved = book.check({ ref: 'r9', generation, name: 'Delete account' }, { present: true, name: 'Pay now' })
  assert.deepEqual(moved, { ok: false, problem: 'renamed' })
  assert.equal(book.check({ ref: 'r9', generation, name: 'Delete account' }, { present: true, name: 'Delete account' }).ok, true)
})

test('a malformed reference is refused before anything is looked up', () => {
  const book = new RefBook()
  const generation = book.begin()
  for (const ref of ['', 'x1', 'r', 'r-1', 'r1 r2', 'R7', 'r1234567']) {
    assert.equal(REF_PATTERN.test(ref), false, ref)
    assert.equal(book.check({ ref, generation, name: '' }, { present: true, name: '' }).problem, 'malformed', ref)
  }
  assert.equal(REF_PATTERN.test('r0'), true)
})

test('every refusal has its own sentence, and none of them says "try again" alone', () => {
  const seen = new Set<string>()
  for (const problem of ['malformed', 'generation', 'removed', 'renamed'] as const) {
    const sentence = refProblemMessage(problem, 'r4')
    assert.ok(sentence.length > 10, problem)
    assert.equal(seen.has(sentence), false, `two problems share the sentence: ${sentence}`)
    seen.add(sentence)
  }
  assert.match(refProblemMessage('renamed', 'r4'), /名字变了/)
})

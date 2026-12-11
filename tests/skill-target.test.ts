/**
 * @kind regression
 *
 * Turning a recorded target back into a live reference.
 *
 * Every case here is a decision the card made, and each one has a wrong answer that would look fine in a demo:
 * pick the first similar control (clicks the wrong thing), retry forever on a moving page (reads as stuck), or
 * treat a shared id as a match (touches a different element than the one recorded).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { matchRef, type MatchNode } from '../src/agent/skill-target.js'

const node = (ref: string, extra: Partial<MatchNode> = {}): MatchNode => ({ ref, tag: 'button', ...extra })

test('an exact, unique id wins before anything else', () => {
  const nodes = [node('r1', { name: 'Save' }), node('r2', { id: 'go', name: 'Go' })]
  const result = matchRef({ tag: 'button', id: 'go', name: 'Go' }, nodes)
  assert.deepEqual(result, { ok: true, ref: 'r2', basis: 'id' })
})

test('a name attribute is used when no id was recorded', () => {
  const nodes = [node('r1', { name: 'search' }), node('r2', { name: 'other' })]
  assert.deepEqual(matchRef({ tag: 'input', name: 'search' }, nodes), { ok: true, ref: 'r1', basis: 'name' })
})

test('role and accessible name together, when that is all the recording has', () => {
  const nodes = [node('r1', { role: 'link', name: 'Docs' }), node('r2', { role: 'button', name: 'Docs' })]
  assert.deepEqual(matchRef({ tag: 'a', role: 'link', label: 'Docs' }, nodes), { ok: true, ref: 'r1', basis: 'role+name' })
})

test('tag and visible text as the last resort', () => {
  const nodes = [node('r1', { name: 'Cancel' }), node('r2', { name: 'Delete' })]
  assert.deepEqual(matchRef({ tag: 'button', label: 'Delete' }, nodes), { ok: true, ref: 'r2', basis: 'tag+name' })
})

// The命门: more than one candidate, and no exact id among them, is a stop. There is no "first one" here.
test('several similar controls stop the replay instead of picking one', () => {
  const nodes = [node('r1', { name: 'Delete' }), node('r2', { name: 'Delete' }), node('r3', { name: 'Delete' })]
  const result = matchRef({ tag: 'button', label: 'Delete' }, nodes)
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.reason : '', /found 3 similar controls/)
})

test('several matches still resolve when exactly one of them carries the recorded id', () => {
  const nodes = [node('r1', { name: 'Delete' }), node('r2', { id: 'row-2-delete', name: 'Delete' })]
  assert.deepEqual(matchRef({ tag: 'button', id: 'row-2-delete', label: 'Delete' }, nodes), {
    ok: true,
    ref: 'r2',
    basis: 'id'
  })
})

test('a shared id is not a match: the recording no longer names one control', () => {
  const nodes = [node('r1', { id: 'dup' }), node('r2', { id: 'dup' })]
  const result = matchRef({ tag: 'button', id: 'dup' }, nodes)
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.reason : '', /share the recorded id/)
})

test('nothing similar stops with the sentence a person can act on', () => {
  const result = matchRef({ tag: 'button', label: 'Gone' }, [node('r1', { name: 'Still here' })])
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.reason : '', /not on this page any more/)
})

// Positive control for the matcher itself: an empty page must not match a target that looks trivially true.
test('an empty observation matches nothing, even for a bare tag', () => {
  assert.equal(matchRef({ tag: 'button' }, []).ok, false)
})

// Whitespace in a recording is not a different control.
test('surrounding whitespace does not change a match', () => {
  assert.deepEqual(matchRef({ tag: 'button', label: '  Go  ' }, [node('r1', { name: 'Go' })]), {
    ok: true,
    ref: 'r1',
    basis: 'tag+name'
  })
})

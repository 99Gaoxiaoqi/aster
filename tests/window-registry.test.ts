/**
 * @kind behavior
 *
 * The registry is the one place "which windows exist and what may see them" is decided. The
 * dangerous failure is silent: a private or Little window present in `regular()` would make every
 * enumeration that trusts it leak, so membership and recency are asserted directly.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { WindowRegistry } from '../src/main/window-registry.js'

test('regular() excludes private and Little windows by construction', () => {
  const registry = new WindowRegistry<string>()
  registry.add(1, 'regular', 'one')
  registry.add(2, 'private', 'two')
  registry.add(3, 'little', 'three')
  registry.add(4, 'regular', 'four')

  assert.deepEqual(registry.regular().map((entry) => entry.value), ['one', 'four'])
  assert.deepEqual(registry.ofKind('private').map((entry) => entry.value), ['two'])
  assert.deepEqual(registry.ofKind('little').map((entry) => entry.value), ['three'])
})

test('mostRecentRegular follows focus, not creation order', () => {
  const registry = new WindowRegistry<string>()
  registry.add(1, 'regular', 'first')
  registry.add(2, 'regular', 'second')
  assert.equal(registry.mostRecentRegular()?.value, 'second')

  registry.touch(1)
  assert.equal(registry.mostRecentRegular()?.value, 'first')
})

test('a private window can be the most recent window but never the most recent regular', () => {
  const registry = new WindowRegistry<string>()
  registry.add(1, 'regular', 'regular')
  registry.add(2, 'private', 'private')
  assert.equal(registry.mostRecent()?.value, 'private')
  assert.equal(registry.mostRecent('private')?.value, 'private')
  assert.equal(registry.mostRecentRegular()?.value, 'regular')
})

test('removing a window takes it out of recency and every enumeration', () => {
  const registry = new WindowRegistry<string>()
  registry.add(1, 'regular', 'one')
  registry.add(2, 'regular', 'two')
  registry.touch(1)
  assert.equal(registry.mostRecentRegular()?.value, 'one')

  const removed = registry.remove(1)
  assert.equal(removed?.value, 'one')
  assert.equal(registry.get(1), undefined)
  assert.equal(registry.has(1), false)
  assert.equal(registry.mostRecentRegular()?.value, 'two')
  assert.deepEqual(registry.regular().map((entry) => entry.value), ['two'])
})

test('touching an unknown id is ignored rather than resurrecting it', () => {
  const registry = new WindowRegistry<string>()
  registry.add(1, 'regular', 'one')
  registry.remove(1)
  registry.touch(1)
  assert.equal(registry.get(1), undefined)
  assert.equal(registry.mostRecentRegular(), null)
})

test('an empty registry answers null instead of an invented window', () => {
  const registry = new WindowRegistry<number>()
  assert.deepEqual(registry.all(), [])
  assert.equal(registry.mostRecent(), null)
  assert.equal(registry.mostRecentRegular(), null)
  assert.equal(registry.remove(9), undefined)
})

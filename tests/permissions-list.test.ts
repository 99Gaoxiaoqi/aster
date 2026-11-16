/**
 * @kind regression
 *
 * The remembered-permission list's ordering and wording. Both look trivial until a revoke happens and
 * the row under the pointer moves, or a timestamp is shown with a precision it does not have.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { groupByOrigin } from '../src/renderer/src/permissions-list.js'
import { describeAge } from '../src/renderer/src/relative-time.js'
import type { PermissionRow } from '../src/renderer/src/permissions-list.js'

const row = (origin: string, action: PermissionRow['action'], updatedAt = 0): PermissionRow => ({
  origin,
  action,
  updatedAt
})

test('rows are grouped by origin and the groups come out in a stable order', () => {
  const groups = groupByOrigin([row('b.example', 'send'), row('a.example', 'post'), row('b.example', 'delete')])
  assert.deepEqual(groups.map((group) => group.origin), ['a.example', 'b.example'])
  assert.deepEqual(groups[1].rows.map((entry) => entry.action), ['delete', 'send'])
})

test('actions inside one origin are sorted, so a revoke does not reshuffle the row under the pointer', () => {
  const groups = groupByOrigin([row('x.example', 'upload'), row('x.example', 'delete'), row('x.example', 'submit')])
  assert.deepEqual(groups[0].rows.map((entry) => entry.action), ['delete', 'submit', 'upload'])
})

test('an empty list groups to nothing rather than to one empty origin', () => {
  assert.deepEqual(groupByOrigin([]), [])
})

test('ages are coarse on purpose, and a clock that went backwards is not a negative age', () => {
  const now = 1_000_000_000_000
  assert.equal(describeAge(now - 30_000, now), '刚刚')
  assert.equal(describeAge(now - 5 * 60_000, now), '5 分钟前')
  assert.equal(describeAge(now - 3 * 3_600_000, now), '3 小时前')
  assert.equal(describeAge(now - 2 * 86_400_000, now), '2 天前')
  // A grant stamped in the future (clock skew, or a restored file) must not render "-3 分钟前".
  assert.equal(describeAge(now + 180_000, now), '刚刚')
})

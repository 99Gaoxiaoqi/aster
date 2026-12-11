/**
 * @kind behavior
 *
 * The adapter between the collector and the judge. Four things it must never do: report an empty list
 * when collection was unavailable, treat a throw as "no requests", count a request from before the
 * window as this action's effect, or let a 0 cursor mean "everything".
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { networkSourceOf, type NetworkSnapshot } from '../src/main/interaction/network-source.js'

const snapshot = (overrides: Partial<NetworkSnapshot> = {}): NetworkSnapshot => ({
  available: true,
  cursor: 12,
  entries: [
    { seq: 10, requestId: 'a', method: 'GET', url: 'https://x.test/old', status: 200, type: 'Fetch', ts: '2026-12-11T10:00:00.000Z' },
    { seq: 12, requestId: 'b', method: 'POST', url: 'https://x.test/save', status: null, type: 'XHR', ts: '2026-12-11T10:00:01.000Z' }
  ],
  ...overrides
})

test('the window starts after everything already collected: old requests are not this click', () => {
  const source = networkSourceOf({ networkList: () => snapshot() }, 5)
  assert.equal(source.available, true)
  assert.equal(source.cursor, 12)
  assert.deepEqual(source.entriesAfter(source.cursor).map((entry) => entry.requestId), [])
})

test('a request that arrives after the source was made is still seen', () => {
  // The click causes the request, so the first read cannot contain it. A snapshot-only source would
  // answer "nothing pending" for exactly the window that had something pending.
  let reads = 0
  const first = snapshot()
  const later = snapshot({
    cursor: 13,
    entries: [...first.entries, { seq: 13, requestId: 'd', method: 'POST', url: 'https://x.test/save', status: null, type: 'Fetch', ts: '2026-12-11T10:00:03.000Z' }]
  })
  const source = networkSourceOf(
    {
      networkList: () => {
        reads += 1
        return reads === 1 ? first : later
      }
    },
    5
  )
  assert.equal(reads, 1)
  assert.equal(source.cursor, 12)
  assert.deepEqual(source.entriesAfter(12).map((entry) => entry.requestId), ['d'])
  assert.equal(reads, 2)
})

test('entries after the cursor keep their status: null stays absent, never zero', () => {
  const later = snapshot({
    cursor: 20,
    entries: [
      { seq: 21, requestId: 'c', method: 'POST', url: 'https://x.test/save', status: null, type: 'XHR', ts: '2026-12-11T10:00:02.000Z' }
    ]
  })
  const source = networkSourceOf({ networkList: () => later }, 5)
  const [entry] = source.entriesAfter(20)
  // A pending request has no status at all: `status: 0` would read as a response that failed oddly.
  assert.equal(entry?.status, undefined)
  assert.equal(entry?.resourceType, 'XHR')
})

test('available:false carries its reason and no entries', () => {
  const source = networkSourceOf(
    { networkList: () => snapshot({ available: false, reason: 'Network.enable 没有回应。', entries: [] }) },
    5
  )
  assert.equal(source.available, false)
  assert.match(source.reason ?? '', /Network\.enable/)
  assert.deepEqual(source.entriesAfter(0), [])
})

test('a throw from the collector becomes a reason, not an empty list', () => {
  const source = networkSourceOf(
    {
      networkList: () => {
        throw new Error('无法附加网络采集：找不到这个标签（可能已关闭）。')
      }
    },
    5
  )
  assert.equal(source.available, false)
  assert.match(source.reason ?? '', /找不到这个标签/)
})

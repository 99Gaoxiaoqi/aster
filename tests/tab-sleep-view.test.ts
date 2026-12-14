/**
 * The shape the sleep planner reads, and nothing else.
 *
 * `sleepCandidates` was a method on `BrowserManager`, where no test could reach it: the class imports
 * `electron` and `rg "new BrowserManager" src/ tests/` finds nothing, so the mapping ran in production
 * and never in the suite. These assertions describe the behaviour the method had at `717ebbe`, not the
 * behaviour the move produced - and they are a ratchet, not proof of the move: proof is the line-by-line
 * comparison in the commit (#133).
 *
 * Each case names the line it came from in `717ebbe:src/main/browser-manager.ts`.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { sleepCandidatesOf, type SleepCandidateRecord } from '../src/main/tab-sleep-view.js'

const record = (over: Partial<SleepCandidateRecord> & { id: number }): SleepCandidateRecord => ({
  agent: false,
  url: `https://tab-${over.id}.test/`,
  lastActiveAt: 0,
  suspendedUrl: null,
  view: { webContents: { getURL: () => `https://tab-${over.id}.test/` } },
  ...over
})

test('a sleeping tab is described by the url it will return to, not by its renderer', () => {
  // `url: record.suspendedUrl ?? record.view.webContents.getURL()` - and the right-hand side must not run
  // when the tab is asleep: a suspended tab's renderer may be gone, and asking it for a url is how "the
  // tab came back blank" gets written.
  const asleep = record({
    id: 1,
    suspendedUrl: 'https://before.test/',
    view: {
      webContents: {
        getURL: () => {
          throw new Error('a suspended tab must not be asked for its url')
        }
      }
    }
  })
  const [candidate] = sleepCandidatesOf([asleep], null, [])
  assert.equal(candidate.url, 'https://before.test/')
  assert.equal(candidate.suspended, true, 'a tab with a suspended url is asleep, whatever its view says')
})

test('an awake tab is described by its current url, and is not asleep', () => {
  const awake = record({ id: 2, url: 'https://now.test/', view: { webContents: { getURL: () => 'https://now.test/' } } })
  const [candidate] = sleepCandidatesOf([awake], null, [])
  assert.equal(candidate.url, 'https://now.test/')
  assert.equal(candidate.suspended, false, 'a tab with no suspended url is awake')
})

test('pinned comes from the caller list, matched against the url a sleeping tab will return to', () => {
  // `pinned: (this.pinnedUrls?.() ?? []).includes(record.suspendedUrl ?? record.url)`: the pinned list holds
  // the page a tab was last on, so a sleeping tab whose pinned entry is its suspended url must still match.
  const awakePinned = record({ id: 3, url: 'https://pinned.test/' })
  const asleepPinned = record({ id: 4, suspendedUrl: 'https://pinned-asleep.test/' })
  const other = record({ id: 5, url: 'https://other.test/' })
  const out = sleepCandidatesOf([awakePinned, asleepPinned, other], null, ['https://pinned.test/', 'https://pinned-asleep.test/'])
  assert.deepEqual(out.map((c) => c.pinned), [true, true, false])
})

test('active, agent and lastActiveAt come from the record and the id passed in', () => {
  const first = record({ id: 6, agent: true, lastActiveAt: 1_700_000_000_000 })
  const second = record({ id: 7, agent: false, lastActiveAt: 42 })
  const out = sleepCandidatesOf([first, second], 7, [])
  assert.deepEqual(out.map((c) => c.id), ['6', '7'], 'ids are strings in the planner shape, numbers in the record')
  assert.deepEqual(out.map((c) => c.active), [false, true], 'active is `id === activeId`')
  assert.deepEqual(out.map((c) => c.agent), [true, false])
  assert.deepEqual(out.map((c) => c.lastActiveAt), [1_700_000_000_000, 42])
})

test('no active tab is expressible, and it is not zero', () => {
  // The method's parameter is `number | null`, and `null` must mean "nothing is in front" - not "tab 0".
  const zero = record({ id: 0 })
  const [candidate] = sleepCandidatesOf([zero], null, [])
  assert.equal(candidate.active, false, 'tab 0 is not active when no tab is in front')
})

test('an empty window maps to an empty list, which the planner treats as "nothing to do"', () => {
  assert.deepEqual(sleepCandidatesOf([], 3, []), [])
})

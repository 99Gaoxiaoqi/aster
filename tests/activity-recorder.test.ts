/**
 * @kind regression
 *
 * The recorder's gate and its arithmetic:
 *   - a private tab, an excluded site and a sensitive page write nothing;
 *   - a page in front accrues active time only while the system is not idle;
 *   - a block at 90 points is queued for the observer, a glance is not;
 *   - a harvest's selected text becomes an action on the visit it belonged to.
 *
 * These are exactly the places where a "working" recorder would quietly record
 * something the user asked it not to, or call a glance a piece of work.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { ActivityDb } from '../src/main/activity-db'
import { ActivityRecorder, type RecorderHost, type RecorderTab } from '../src/main/activity-recorder'

const created: string[] = []
const opened: ActivityDb[] = []
after(() => {
  for (const db of opened.splice(0)) db.close()
  for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const scratch = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-activity-recorder-'))
  created.push(directory)
  return path.join(directory, 'trace.db')
}

interface Harness {
  db: ActivityDb
  recorder: ActivityRecorder
  clock: { now: number; idle: number }
  tabs: Map<number, RecorderTab>
  front: number | null
  excluded: string[]
  harvested: unknown
  closed: Array<{ blockId: number; queued: boolean }>
}

const harness = (): Harness => {
  const db = new ActivityDb(scratch())
  opened.push(db)
  const harness: Harness = {
    db,
    clock: { now: 1_000, idle: 0 },
    tabs: new Map(),
    front: null,
    excluded: [],
    harvested: null,
    closed: [],
    recorder: undefined as unknown as ActivityRecorder
  }
  const host: RecorderHost = {
    settings: () => ({ excludedSites: harness.excluded }),
    frontTab: () => harness.front,
    tab: (id) => harness.tabs.get(id) ?? null,
    agentDriven: (id) => harness.tabs.get(id)?.agent === true,
    idleSeconds: () => harness.clock.idle,
    now: () => harness.clock.now,
    execute: async () => harness.harvested
  }
  harness.recorder = new ActivityRecorder(db, host, (blockId, queued) => {
    harness.closed.push({ blockId, queued })
  })
  harness.recorder.opened({
    id: 1,
    url: 'aster://newtab',
    title: 'New tab',
    private: false,
    agent: false
  })
  harness.tabs.set(1, { id: 1, url: 'aster://newtab', title: 'New tab', private: false, agent: false })
  harness.front = 1
  return harness
}

const navigate = (
  harness: Harness,
  url: string,
  options: { sameDocument?: boolean; index?: number; length?: number } = {}
): void => {
  const tab = harness.tabs.get(1)
  if (tab !== undefined) tab.url = url
  harness.recorder.navigation({
    tabId: 1,
    url,
    isSameDocument: options.sameDocument ?? false,
    rendererInitiated: false,
    index: options.index ?? 0,
    length: options.length ?? 1
  })
}

test('a search page becomes a visit and a search action', () => {
  const h = harness()
  navigate(h, 'https://www.google.com/search?q=light+flights')
  const block = h.db.blocksIn(['open'])[0]
  assert.ok(block)
  const visits = h.db.blockVisits(block.id)
  assert.equal(visits.length, 1)
  assert.equal(visits[0]?.host, 'google.com')
  assert.equal(visits[0]?.transition, 'typed')
  assert.deepEqual(h.db.blockActions(block.id).map((action) => action.kind), ['search'])
})

test('active time accrues only for the page in front while the system is awake', async () => {
  const h = harness()
  navigate(h, 'https://example.com/read')
  h.clock.now += 5_000
  h.recorder.tick()
  h.clock.now += 5_000
  h.clock.idle = 120
  h.recorder.tick()
  h.clock.idle = 0
  h.clock.now += 5_000
  h.recorder.tick()
  const block = h.db.blocksIn(['open'])[0]
  assert.ok(block)
  assert.equal(h.db.blockVisits(block.id)[0]?.activeMs, 10_000)
})

test('a block at the attention threshold is queued; a glance is light', () => {
  const read = harness()
  navigate(read, 'https://www.google.com/search?q=flights')
  // 18 ticks = 90 seconds of reading, plus a search (15): over WRITE_UP_SCORE.
  for (let index = 0; index < 18; index += 1) {
    read.clock.now += 5_000
    read.recorder.tick()
  }
  read.recorder.suspend()
  assert.equal(read.closed.at(-1)?.queued, true)
  assert.equal(read.db.blocksIn(['queued']).length, 1)

  const glance = harness()
  navigate(glance, 'https://example.com/products')
  glance.clock.now += 5_000
  glance.recorder.tick()
  glance.recorder.suspend()
  assert.equal(glance.closed.at(-1)?.queued, false)
  assert.equal(glance.db.blocksIn(['light']).length, 1)
})

test('a private tab and an excluded site write no visit at all', () => {
  const h = harness()
  h.tabs.set(2, { id: 2, url: 'aster://newtab', title: 'Private', private: true, agent: false })
  h.recorder.opened(h.tabs.get(2)!)
  h.recorder.navigation({
    tabId: 2,
    url: 'https://example.com/private',
    isSameDocument: false,
    rendererInitiated: false,
    index: 0,
    length: 1
  })

  h.excluded = ['private.example']
  navigate(h, 'https://private.example/page')
  assert.deepEqual(h.db.blocksIn(['open']), [])
})

test('a sensitive page is skipped even when the site is not in the user list', () => {
  const h = harness()
  navigate(h, 'https://paypal.com/checkout')
  assert.deepEqual(h.db.blocksIn(['open']), [])
})

test('a harvest turns selected text into an action on the visit it belongs to', async () => {
  const h = harness()
  navigate(h, 'https://example.com/article')
  h.harvested = {
    scroll: 42,
    events: [{ k: 'select', t: 'a sentence the user highlighted', at: 2_000 }]
  }
  h.clock.now += 20_000
  h.recorder.tick()
  await h.recorder.settle()
  const block = h.db.blocksIn(['open'])[0]
  assert.ok(block)
  const visit = h.db.blockVisits(block.id)[0]
  assert.equal(visit?.scroll, 42)
  assert.deepEqual(
    h.db.blockActions(block.id).map((action) => [action.kind, action.text]),
    [['select', 'a sentence the user highlighted']]
  )
})

test('a hash change stays one visit; a query-only search is a new visit', () => {
  const h = harness()
  navigate(h, 'https://example.com/search?q=one')
  navigate(h, 'https://example.com/search?q=one#section', { sameDocument: true })
  let block = h.db.blocksIn(['open'])[0]
  assert.equal(h.db.blockVisits(block!.id).length, 1)
  // A single-page app that changes only the query is a new search, so it is a new visit.
  navigate(h, 'https://example.com/search?q=two', { sameDocument: true, index: 1, length: 2 })
  block = h.db.blocksIn(['open'])[0]
  assert.equal(h.db.blockVisits(block!.id).length, 2)
})

test('a tab opened directly at its url records that first page instead of treating it as a reload', () => {
  const h = harness()
  h.tabs.set(3, {
    id: 3,
    url: 'https://example.com/direct',
    title: 'Direct',
    private: false,
    agent: false
  })
  h.recorder.opened(h.tabs.get(3)!)
  h.recorder.navigation({
    tabId: 3,
    url: 'https://example.com/direct',
    isSameDocument: false,
    rendererInitiated: false,
    index: 0,
    length: 1
  })
  const block = h.db.blocksIn(['open'])[0]
  assert.ok(block)
  assert.equal(h.db.blockVisits(block.id).length, 1)
  assert.equal(h.db.blockVisits(block.id)[0]?.url, 'https://example.com/direct')
})

test('time after a suspend starts a new block, and does not accrue onto the closed one', () => {
  const h = harness()
  navigate(h, 'https://example.com/read')
  h.clock.now += 5_000
  h.recorder.tick()
  h.recorder.suspend()
  const closed = h.db.blocksIn(['light', 'queued'])[0]
  assert.ok(closed)
  const closedVisit = h.db.blockVisits(closed.id)[0]
  assert.equal(closedVisit?.activeMs, 5_000)
  // Back at the same page, no navigation: attention resumes as a new visit in a new block.
  h.clock.now += 5_000
  h.recorder.tick()
  const resumed = h.db.blocksIn(['open'])[0]
  assert.ok(resumed)
  assert.notEqual(resumed.id, closed.id)
  assert.equal(h.db.blockVisits(resumed.id)[0]?.transition, 'resumed')
  assert.equal(h.db.blockVisits(closed.id)[0]?.activeMs, 5_000)
})

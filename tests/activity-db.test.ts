/**
 * @kind regression
 *
 * The trace store's promises: notes replace as one unit, threads count what
 * points at them, an excluded site leaves nothing behind, and a reopen shows the
 * same data. These are the facts the Activity page renders directly, so a bug
 * here is a wrong sentence on screen rather than a hidden performance problem.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { ActivityDb, type NoteInput } from '../src/main/activity-db'

const created: string[] = []
const opened: ActivityDb[] = []
const tracked = (db: ActivityDb): ActivityDb => {
  opened.push(db)
  return db
}
after(() => {
  for (const db of opened.splice(0)) db.close()
  for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const scratch = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-activity-db-'))
  created.push(directory)
  return path.join(directory, 'activity-trace.db')
}

const note = (overrides: Partial<NoteInput> = {}): NoteInput => ({
  model: 'pi/model',
  goal: 'Compare flight options',
  summary: 'Opened three airlines and compared March fares.',
  status: 'ongoing',
  pages: [
    { visitId: 1, url: 'https://airline.example/a', title: 'A fares', at: 100 },
    { visitId: 2, url: 'https://airline.example/b', title: 'B fares', at: 200 }
  ],
  threadId: null,
  startedAt: 100,
  endedAt: 300,
  hosts: ['airline.example'],
  withAgent: false,
  ...overrides
})

const seed = (db: ActivityDb): { session: number; block: number } => {
  const session = db.startSession(100)
  const block = db.addBlock(session, 100)
  db.addVisit({
    sessionId: session,
    blockId: block,
    tabId: 1,
    url: 'https://airline.example/a',
    host: 'airline.example',
    title: 'A fares',
    transition: 'typed',
    actor: 'user',
    parentId: null,
    startedAt: 100
  })
  db.addAction({ visitId: 1, blockId: block, at: 150, kind: 'search', actor: 'user', text: 'march fares' })
  return { session, block }
}

test('visits and actions come back in the block, with the active time they accrued', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  db.updateVisit(1, { activeMs: 5_000, scroll: 40, endedAt: 500 })
  const visits = db.blockVisits(block)
  assert.equal(visits.length, 1)
  assert.equal(visits[0]?.activeMs, 5_000)
  assert.equal(visits[0]?.scroll, 40)
  assert.equal(visits[0]?.host, 'airline.example')
  assert.deepEqual(db.blockActions(block).map((action) => action.kind), ['search'])
})

test('one write-up replaces the previous notes of a block as a unit', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  assert.equal(db.writeNotes(block, [note(), note({ goal: 'Second' })], 1_000), 2)
  assert.equal(db.recentNotes().length, 2)
  assert.equal(db.writeNotes(block, [note({ goal: 'Rewritten' })], 2_000), 1)
  assert.deepEqual(db.recentNotes().map((entry) => entry.goal), ['Rewritten'])
})

test('a thread counts the notes that point at it, and its status can move on', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  const thread = db.addThread({ title: 'March travel', progress: 'Comparing fares', at: 100 })
  db.writeNotes(block, [note({ threadId: thread })], 1_000)
  const stored = db.thread(thread)
  assert.equal(stored?.noteCount, 1)
  assert.equal(stored?.status, 'ongoing')
  db.updateThread(thread, { status: 'done', progress: 'Booked the Tuesday flight', lastActiveAt: 900 })
  const updated = db.thread(thread)
  assert.equal(updated?.status, 'done')
  assert.equal(updated?.progress, 'Booked the Tuesday flight')
  assert.equal(db.threads(['done']).length, 1)
  assert.equal(db.threads(['ongoing']).length, 0)
})

test('an excluded site takes its visits, its actions and the notes that rest on it', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  db.addVisit({
    sessionId: 1,
    blockId: block,
    tabId: 2,
    url: 'https://private.example/secret',
    host: 'private.example',
    title: 'Private',
    transition: 'link',
    actor: 'user',
    parentId: 1,
    startedAt: 200
  })
  db.addAction({ visitId: 2, blockId: block, at: 210, kind: 'copy', actor: 'user', text: 'x' })
  const thread = db.addThread({ title: 'Secret research', progress: '', at: 200 })
  db.writeNotes(
    block,
    [
      note({
        hosts: ['private.example'],
        threadId: thread,
        pages: [{ visitId: 2, url: 'https://private.example/secret', title: '', at: 200 }]
      }),
      note()
    ],
    1_000
  )
  assert.equal(db.forgetSite('private.example'), 1)
  assert.deepEqual(db.blockVisits(block).map((visit) => visit.host), ['airline.example'])
  assert.deepEqual(db.recentNotes().map((entry) => entry.goal), ['Compare flight options'])
  assert.equal(db.thread(thread), undefined, 'a thread whose only note rested on the site goes with it')
})

test('clearing leaves no trace and no notes, and a reopen starts empty', () => {
  const file = scratch()
  const db = tracked(new ActivityDb(file))
  const { block } = seed(db)
  const thread = db.addThread({ title: 'March travel', progress: '', at: 100 })
  db.writeNotes(block, [note({ threadId: thread })], 1_000)
  db.clear()
  assert.equal(db.recentNotes().length, 0)
  assert.equal(db.threads().length, 0)
  assert.equal(db.blockVisits(block).length, 0)
  db.close()
  const reopened = tracked(new ActivityDb(file))
  assert.equal(reopened.recentNotes().length, 0)
  assert.equal(reopened.health().ok, true)
})

test('a block that failed is due only after its retry time, and Try again resets it', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  db.setBlockState(block, 'failed', { attempts: 1, retryAt: 5_000 })
  assert.equal(db.nextBlockToWrite(3, 4_000), undefined)
  assert.equal(db.nextBlockToWrite(3, 5_000)?.id, block)
  db.retryFailedBlocks()
  assert.equal(db.nextBlockToWrite(3, 0)?.id, block)
})

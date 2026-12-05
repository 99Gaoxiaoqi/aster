/**
 * @kind regression
 *
 * The observer's two jobs: turn a block into notes that cite real pages, and
 * report a failure the user can act on. The failure half matters as much as the
 * success half - "no summary" over a working feature is the shape that sends
 * someone to the wrong settings page.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { ActivityDb } from '../src/main/activity-db'
import { ActivityObserver, parseNotes } from '../src/main/activity-observer'

const created: string[] = []
const opened: ActivityDb[] = []
after(() => {
  for (const db of opened.splice(0)) db.close()
  for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const scratch = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-activity-observer-'))
  created.push(directory)
  return path.join(directory, 'trace.db')
}

const newDb = (): ActivityDb => {
  const db = new ActivityDb(scratch())
  opened.push(db)
  return db
}

const blockWithPage = (db: ActivityDb, at = 1_000): number => {
  const session = db.startSession(at)
  const block = db.addBlock(session, at)
  db.addVisit({
    sessionId: session,
    blockId: block,
    tabId: 1,
    url: 'https://airline.example/fares',
    host: 'airline.example',
    title: 'March fares',
    transition: 'typed',
    actor: 'user',
    parentId: null,
    startedAt: at
  })
  db.updateVisit(1, { activeMs: 120_000, endedAt: at + 120_000 })
  db.addAction({ visitId: 1, blockId: block, at: at + 10, kind: 'search', actor: 'user', text: 'march fares' })
  db.setBlockState(block, 'queued')
  return block
}

const harness = (db: ActivityDb, interpret: (request: { prompt: string }) => Promise<{ text: string; model: string }>) => {
  const calls: Array<{ prompt: string }> = []
  const observer = new ActivityObserver(db, {
    interpret: async (request) => {
      calls.push({ prompt: request.prompt })
      return interpret(request)
    },
    locale: () => 'zh-CN',
    changed: () => undefined
  })
  return { observer, calls }
}

test('a successful write-up stores notes on the block and a thread they created', async () => {
  const db = newDb()
  const block = blockWithPage(db)
  const { observer, calls } = harness(db, async () => ({
    text: JSON.stringify({
      notes: [
        {
          pages: [1],
          goal: 'Compare March flights',
          summary: 'Looked at fares for the second week of March.',
          status: 'ongoing',
          thread: { new: 'March trip', progress: 'Comparing fares' }
        }
      ]
    }),
    model: 'pi/model'
  }))
  await observer.kick()
  assert.equal(calls.length, 1)
  const notes = db.recentNotes()
  assert.equal(notes.length, 1)
  assert.equal(notes[0]?.goal, 'Compare March flights')
  assert.deepEqual(notes[0]?.hosts, ['airline.example'])
  assert.equal(notes[0]?.threadId, db.threads()[0]?.id)
  assert.equal(db.threads()[0]?.noteCount, 1)
  assert.equal(db.blocksIn(['done']).some((entry) => entry.id === block), true)
  assert.equal(observer.status().error, null)
})

test('a failure keeps the model’s own words and puts the block back after its retry time', async () => {
  const db = newDb()
  const block = blockWithPage(db)
  const { observer } = harness(db, async () => {
    throw new Error('HTTP 401: invalid api key')
  })
  await observer.kick()
  const failed = db.blocksIn(['failed'])[0]
  assert.equal(failed?.id, block)
  assert.equal(failed?.attempts, 1)
  const status = observer.status()
  assert.equal(status.state, 'failed')
  assert.match(status.error ?? '', /invalid api key/)
  assert.equal(status.failed, 0, 'one failed try is not a block the observer gave up on')
})

test('Try again re-queues a failed block, and the next pass can succeed', async () => {
  const db = newDb()
  blockWithPage(db)
  let answer = false
  const { observer } = harness(db, async () => {
    if (!answer) throw new Error('network down')
    return {
      text: JSON.stringify({
        notes: [{ pages: [1], goal: 'Compare March flights', summary: 'Done.', status: 'done', thread: null }]
      }),
      model: 'pi/model'
    }
  })
  await observer.kick()
  assert.equal(observer.status().error, 'network down')
  answer = true
  await observer.retryFailed()
  assert.equal(db.recentNotes().length, 1)
  assert.equal(observer.status().error, null)
})

test('a note that cites no real page is dropped, but the block is still finished', async () => {
  const db = newDb()
  const block = blockWithPage(db)
  const { observer } = harness(db, async () => ({
    text: JSON.stringify({ notes: [{ pages: [99], goal: 'Invented', summary: 'Nowhere.' }] }),
    model: 'pi/model'
  }))
  await observer.kick()
  assert.equal(db.recentNotes().length, 0)
  assert.equal(db.blocksIn(['done']).some((entry) => entry.id === block), true)
})

test('a block without pages is marked light and never reaches the model', async () => {
  const db = newDb()
  const session = db.startSession(1_000)
  const block = db.addBlock(session, 1_000)
  db.setBlockState(block, 'queued')
  const { observer, calls } = harness(db, async () => ({ text: '{"notes":[]}', model: 'pi/model' }))
  await observer.kick()
  assert.equal(calls.length, 0)
  assert.equal(db.blocksIn(['light']).some((entry) => entry.id === block), true)
})

test('a later note can continue the thread an earlier one created', async () => {
  const db = newDb()
  blockWithPage(db, 1_000)
  let nextThread: { id: number; progress: string } | null = null
  const { observer } = harness(db, async () => ({
    text: JSON.stringify({
      notes: [
        {
          pages: [1],
          goal: nextThread === null ? 'Compare March flights' : 'Book the flight',
          summary: 'Read the fares.',
          status: 'ongoing',
          thread: nextThread ?? { new: 'March trip', progress: 'Comparing fares' }
        }
      ]
    }),
    model: 'pi/model'
  }))
  await observer.kick()
  const thread = db.threads()[0]
  assert.ok(thread)
  nextThread = { id: thread.id, progress: 'Ready to book' }
  blockWithPage(db, 10_000)
  // The new block's visit is id 2; its prompt numbers pages from 1 again, so cite 1.
  await observer.kick()
  const updated = db.thread(thread.id)
  assert.equal(updated?.noteCount, 2)
  assert.equal(updated?.progress, 'Ready to book')
})

test('the answer is read leniently, and non-JSON is a failure rather than an empty success', () => {
  assert.equal(parseNotes('sure:\n```json\n{"notes":[{"pages":[1],"goal":"x"}]}\n```')?.length, 1)
  const parsed = parseNotes('{"notes":[{"pages":["1",2],"goal":"  x  ","summary": 3,"status":"weird"}]}')
  assert.deepEqual(parsed?.[0]?.pages, [1, 2])
  assert.equal(parsed?.[0]?.goal, 'x')
  assert.equal(parsed?.[0]?.status, 'done')
  assert.equal(parseNotes('no json here'), null)
  assert.equal(parseNotes('{"notes": "not a list"}'), null)
})

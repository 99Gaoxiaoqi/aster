/**
 * @kind regression
 *
 * The session store owns the JSONL files and the chat index. It creates an empty chat without waiting
 * for a first message, reloads rows through the shared projection, branches with pi's SessionManager
 * while keeping metadata on the branch path, renames, and never deletes a legacy read-only record.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ChatSessionStore } from '../src/agent/pi/chat-sessions.js'
import { ASTER_ROW_CUSTOM_TYPE } from '../src/shared/pi-chat-projection.js'

const T0 = 1792233000000
const CHAT_ID = '33333333-3333-4333-8333-333333333333'

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }

const withTemp = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-pi-sessions-'))
  try {
    await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('create, load, list, rename and delete work on JSONL without waiting for a first prompt', async () => {
  await withTemp(async (dir) => {
    let tick = 0
    const store = new ChatSessionStore({ directory: dir, cwd: dir, now: () => T0 + tick++ })
    const created = await store.create('New chat name', { id: CHAT_ID, engineId: 'direct', model: 'gpt-test', effort: 'high' })
    assert.equal(created.id, CHAT_ID)
    assert.equal(created.readOnly, false)
    assert.equal(created.messages.length, 0)
    assert.equal(created.summary.name, 'New chat name')
    assert.equal(created.engineId, 'direct')
    assert.equal(created.model, 'gpt-test')
    assert.equal(created.effort, 'high')
    assert.equal(existsSync(join(dir, `${CHAT_ID}.jsonl`)), true)
    assert.equal(readFileSync(join(dir, `${CHAT_ID}.jsonl`), 'utf8').trim().split('\n').length >= 4, true)

    const opened = await store.open(CHAT_ID)
    assert.equal(opened?.summary.name, 'New chat name')
    const list = await store.list()
    assert.equal(list.length, 1)
    assert.equal(list[0]?.id, CHAT_ID)
    assert.equal(list[0]?.messageCount, 0)
    assert.equal(list[0]?.readOnly, undefined)

    const renamed = await store.rename(CHAT_ID, 'Renamed chat')
    assert.equal(renamed?.name, 'Renamed chat')
    assert.equal((await store.load(CHAT_ID))?.summary.name, 'Renamed chat')
    assert.equal((await store.latest())?.id, CHAT_ID)

    assert.equal(store.delete(CHAT_ID), true)
    assert.equal(existsSync(join(dir, `${CHAT_ID}.jsonl`)), false)
    assert.equal(await store.load(CHAT_ID), null)
    assert.equal(store.delete(CHAT_ID), false)
  })
})

test('branching keeps the prefix rows, their metadata and the source file untouched', async () => {
  await withTemp(async (dir) => {
    const store = new ChatSessionStore({ directory: dir, cwd: dir, now: () => T0 })
    const created = await store.create('Original', { id: CHAT_ID })
    const manager = created.manager
    assert.ok(manager)
    const appendUser = (text: string, shown: string, at: number): void => {
      manager.appendMessage({ role: 'user', content: text, timestamp: at } as never)
      manager.appendCustomEntry(ASTER_ROW_CUSTOM_TYPE, { rowId: `u-${at}`, role: 'user', displayText: shown, startedAt: at })
    }
    const appendAssistant = (text: string, rowId: string, at: number): void => {
      manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text }], api: 'openai-completions', provider: 'direct', model: 'gpt-test', usage, stopReason: 'stop', timestamp: at } as never)
      manager.appendCustomEntry(ASTER_ROW_CUSTOM_TYPE, { rowId, role: 'assistant', status: 'done', startedAt: at, endedAt: at + 10 })
    }
    appendUser('first wire', 'First shown', T0 + 100)
    appendAssistant('First answer', 'a1', T0 + 200)
    appendUser('second wire', 'Second shown', T0 + 300)
    appendAssistant('Second answer', 'a2', T0 + 400)

    const sourceBefore = readFileSync(join(dir, `${CHAT_ID}.jsonl`), 'utf8')
    const source = await store.load(CHAT_ID)
    assert.ok(source)
    assert.deepEqual(source.messages.map((message) => message.id), ['u-1792233000100', 'a1', 'u-1792233000300', 'a2'])
    assert.equal(source.messages[0]?.text, 'First shown')

    const branch = await store.branch(CHAT_ID, 'a1')
    assert.notEqual(branch.id, CHAT_ID)
    assert.equal(branch.readOnly, false)
    assert.equal(branch.summary.name, 'Original · 分支')
    assert.deepEqual(branch.messages.map((message) => message.id), ['u-1792233000100', 'a1'])
    assert.equal(branch.messages[1]?.text, 'First answer')
    assert.equal(branch.rowEntryIds.has('a2'), false)
    assert.equal(branch.rowEntryIds.size, 2)
    assert.equal(existsSync(join(dir, `${branch.id}.jsonl`)), true)
    assert.equal(readFileSync(join(dir, `${CHAT_ID}.jsonl`), 'utf8'), sourceBefore)
    const branchHeader = JSON.parse(readFileSync(join(dir, `${branch.id}.jsonl`), 'utf8').split('\n')[0]!) as { parentSession?: string; id?: string }
    assert.equal(branchHeader.id, branch.id)
    assert.equal(branchHeader.parentSession, join(dir, `${CHAT_ID}.jsonl`))

    const sourceAgain = await store.load(CHAT_ID)
    assert.deepEqual(sourceAgain?.messages.map((message) => message.id), ['u-1792233000100', 'a1', 'u-1792233000300', 'a2'])
    const summaries = await store.list()
    assert.equal(summaries.length, 2)
    assert.equal(summaries.some((entry) => entry.id === branch.id && entry.name === 'Original · 分支'), true)
  })
})

test('invalid ids, duplicates and missing sources are refused without touching files', async () => {
  await withTemp(async (dir) => {
    const store = new ChatSessionStore({ directory: dir, cwd: dir, now: () => T0 })
    await assert.rejects(() => store.create('bad', { id: '../escape' }), /Chat id is not valid/)
    const created = await store.create('one', { id: CHAT_ID })
    assert.ok(created)
    await assert.rejects(() => store.create('again', { id: CHAT_ID }), /already exists/)
    assert.equal(await store.load('../escape'), null)
    assert.equal(store.delete('../escape'), false)
    await assert.rejects(() => store.branch('missing-id', 'a1'), /not writable/)
    await assert.rejects(() => store.branch(CHAT_ID, 'not-a-row'), /cannot be branched/)
    assert.equal((await store.entries(CHAT_ID)).length >= 1, true)
  })
})

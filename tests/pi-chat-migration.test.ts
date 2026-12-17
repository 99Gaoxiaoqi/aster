/**
 * @kind regression
 *
 * Legacy chat migration has one invariant: no conversation is lost or quietly rewritten. The fixture
 * carries tool rounds, a folded screenshot notice, an engine divider, a stopped reply and a skill card;
 * a valid record moves its original into legacy/ and keeps the projected rows, while an inconsistent
 * record stays untouched and is readable read-only.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ChatSessionStore } from '../src/agent/pi/chat-sessions.js'
import {
  LEGACY_MIGRATION_LOG,
  LEGACY_SCREENSHOT_PLACEHOLDER,
  migrateLegacyChats,
  readLegacyChatView
} from '../src/agent/pi/legacy-migration.js'
import { parsePiSessionJsonl } from '../src/shared/pi-chat-projection.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'pi-chat', 'legacy-tool-switch.json')
const NOW = 1792231300000
const FIXTURE_ID = '11111111-1111-4111-8111-111111111111'
const BAD_ID = '22222222-2222-4222-8222-222222222222'

const withTemp = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-pi-migration-'))
  try {
    await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a legacy chat migrates, validates, backs up and keeps UI rows and wire order', async () => {
  await withTemp(async (dir) => {
    const original = readFileSync(FIXTURE, 'utf8')
    writeFileSync(join(dir, `${FIXTURE_ID}.json`), original, 'utf8')
    const result = await migrateLegacyChats({ chatsDirectory: dir, cwd: dir, now: () => NOW })
    assert.deepEqual(result.migrated, [FIXTURE_ID])
    assert.deepEqual(result.failed, [])
    assert.deepEqual(result.skipped, [])
    assert.equal(existsSync(join(dir, `${FIXTURE_ID}.json`)), false)
    assert.equal(existsSync(join(dir, `${FIXTURE_ID}.jsonl`)), true)
    assert.equal(readFileSync(join(dir, 'legacy', `${FIXTURE_ID}.json`), 'utf8'), original)

    const store = new ChatSessionStore({ directory: dir, cwd: dir, now: () => NOW })
    const summaries = await store.list()
    assert.equal(summaries.length, 1)
    assert.equal(summaries[0]?.id, FIXTURE_ID)
    assert.equal(summaries[0]?.name, '迁移夹具')
    assert.equal(summaries[0]?.readOnly, undefined)
    assert.equal(summaries[0]?.messageCount, 8)

    const record = await store.load(FIXTURE_ID)
    assert.ok(record)
    assert.equal(record.readOnly, false)
    assert.equal(record.engineId, 'direct')
    assert.equal(record.model, 'gpt-test')
    assert.equal(record.effort, 'high')
    assert.deepEqual(record.messages.map((message) => message.id), ['u1', 't1', 't2', 'a1', 'd1', 'u2', 'a2', 's1'])
    const byId = new Map(record.messages.map((message) => [message.id, message]))
    assert.equal(byId.get('u1')?.text, '总结这个页面')
    assert.equal(byId.get('u1')?.skill, 'research')
    assert.equal(byId.get('u1')?.site, 'news.example.com')
    assert.equal(byId.get('u1')?.references?.[0]?.url, 'https://news.example.com/a')
    assert.equal(byId.get('t1')?.toolName, 'screenshot_tab')
    assert.deepEqual(byId.get('t1')?.args, { tabId: 3 })
    assert.deepEqual(byId.get('t1')?.result, { dataUrl: LEGACY_SCREENSHOT_PLACEHOLDER, width: 10, height: 10 })
    assert.equal(byId.get('t2')?.toolName, 'read_tab')
    assert.deepEqual(byId.get('t2')?.result, { ok: true })
    assert.equal(byId.get('a1')?.text, '完成')
    assert.equal(byId.get('d1')?.kind, 'engine-switch')
    assert.equal(byId.get('d1')?.engineName, 'Direct')
    assert.equal(byId.get('a2')?.status, 'stopped')
    assert.equal(byId.get('a2')?.stopReason, 'user')
    assert.equal(byId.get('a2')?.text, '半截回答')
    assert.equal(byId.get('s1')?.kind, 'skill-saved')
    assert.deepEqual(byId.get('s1')?.result, { saved: true, name: 'summarize' })
    assert.equal(record.rowEntryIds.size, 8)

    const parsed = parsePiSessionJsonl(readFileSync(join(dir, `${FIXTURE_ID}.jsonl`), 'utf8'))
    assert.equal(parsed.malformedLines, 0)
    assert.equal(parsed.header?.version, 3)
    assert.equal(parsed.header?.id, FIXTURE_ID)
    const toolResults = parsed.entries.filter((entry) => entry.type === 'message' && (entry.message as { role?: string }).role === 'toolResult')
    assert.equal(toolResults.length, 2)
    const first = toolResults[0]?.message as { content?: Array<{ type?: string; data?: string }>; details?: { dataUrl?: string } }
    assert.ok(first.content?.some((block) => block.type === 'image' && block.data === 'AAAA'))
    assert.equal(first.details?.dataUrl, LEGACY_SCREENSHOT_PLACEHOLDER)
    const captureUserRows = record.messages.filter((message) => message.role === 'user' && /screenshot/i.test(message.text))
    assert.equal(captureUserRows.length, 0, 'the capture notice is folded into its toolResult')

    const logLines = readFileSync(join(dir, LEGACY_MIGRATION_LOG), 'utf8').trim().split('\n')
    assert.equal(logLines.length, 1)
    const log = JSON.parse(logLines[0]!) as { migrated: number; failed: number; skipped: number }
    assert.equal(log.migrated, 1)
    assert.equal(log.failed, 0)
    assert.equal(readFileSync(join(dir, LEGACY_MIGRATION_LOG), 'utf8').includes('总结这个页面'), false)
    assert.equal(readFileSync(join(dir, LEGACY_MIGRATION_LOG), 'utf8').includes('迁移夹具'), false)

    const bytes = readFileSync(join(dir, `${FIXTURE_ID}.jsonl`), 'utf8')
    const again = await migrateLegacyChats({ chatsDirectory: dir, cwd: dir, now: () => NOW + 10 })
    assert.deepEqual(again.migrated, [])
    assert.deepEqual(again.failed, [])
    assert.deepEqual(again.skipped, [])
    assert.equal(readFileSync(join(dir, `${FIXTURE_ID}.jsonl`), 'utf8'), bytes)
    assert.equal(readFileSync(join(dir, LEGACY_MIGRATION_LOG), 'utf8').trim().split('\n').length, 1)

    // The crash-window shape: both files exist, so the top-level legacy file is skipped and kept.
    writeFileSync(join(dir, 'already-migrated.json'), JSON.stringify({ version: 1, id: 'already-migrated', name: 'already', messages: [], wireHistory: [] }), 'utf8')
    writeFileSync(join(dir, 'already-migrated.jsonl'), bytes, 'utf8')
    const skipped = await migrateLegacyChats({ chatsDirectory: dir, cwd: dir, now: () => NOW + 20 })
    assert.deepEqual(skipped.migrated, [])
    assert.deepEqual(skipped.failed, [])
    assert.deepEqual(skipped.skipped, ['already-migrated'])
    assert.equal(existsSync(join(dir, 'already-migrated.json')), true)
    assert.equal(existsSync(join(dir, 'already-migrated.jsonl')), true)
  })
})

test('an inconsistent legacy record stays untouched and is readable read-only', async () => {
  await withTemp(async (dir) => {
    const record = {
      version: 1,
      id: BAD_ID,
      name: '坏记录',
      createdAt: NOW - 2000,
      updatedAt: NOW - 1000,
      messages: [
        { id: 'u1', role: 'user', text: 'hello', startedAt: NOW - 2000 },
        { id: 'a1', role: 'assistant', text: 'old answer', status: 'done', startedAt: NOW - 1500, endedAt: NOW - 1000 }
      ],
      wireHistory: [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'different model answer' }
      ]
    }
    writeFileSync(join(dir, `${BAD_ID}.json`), JSON.stringify(record), 'utf8')
    const result = await migrateLegacyChats({ chatsDirectory: dir, cwd: dir, now: () => NOW })
    assert.deepEqual(result.migrated, [])
    assert.deepEqual(result.skipped, [])
    assert.deepEqual(result.failed.map((item) => item.id), [BAD_ID])
    assert.match(result.failed[0]?.reason ?? '', /did not match the legacy transcript/)
    assert.equal(existsSync(join(dir, `${BAD_ID}.jsonl`)), false)
    assert.equal(existsSync(join(dir, 'legacy', `${BAD_ID}.json`)), false)
    assert.equal(existsSync(join(dir, `${BAD_ID}.json`)), true)
    const log = readFileSync(join(dir, LEGACY_MIGRATION_LOG), 'utf8')
    assert.equal(log.includes('old answer'), false)
    assert.equal(log.includes('different model answer'), false)

    const store = new ChatSessionStore({ directory: dir, cwd: dir, now: () => NOW })
    const summaries = await store.list()
    assert.equal(summaries[0]?.readOnly, true)
    assert.equal(summaries[0]?.name, '坏记录')
    const recordView = await store.load(BAD_ID)
    assert.ok(recordView)
    assert.equal(recordView.readOnly, true)
    assert.equal(recordView.manager, null)
    assert.deepEqual(recordView.messages.map((message) => message.text), ['hello', 'old answer'])
    assert.equal(store.delete(BAD_ID), false)
    assert.equal(await store.rename(BAD_ID, 'renamed'), null)
    assert.equal(existsSync(join(dir, `${BAD_ID}.json`)), true)

    const legacyView = readLegacyChatView(join(dir, `${BAD_ID}.json`), BAD_ID, NOW)
    assert.equal(legacyView?.readOnly, true)
    assert.equal(legacyView?.messages.length, 2)
  })
})

test('an empty legacy chat migrates without inventing rows', async () => {
  await withTemp(async (dir) => {
    const id = '33333333-3333-4333-8333-333333333333'
    writeFileSync(
      join(dir, `${id}.json`),
      JSON.stringify({ version: 1, id, name: 'Empty legacy chat', createdAt: NOW - 1000, updatedAt: NOW - 500, messages: [], wireHistory: [] }),
      'utf8'
    )
    const result = await migrateLegacyChats({ chatsDirectory: dir, cwd: dir, now: () => NOW })
    assert.deepEqual(result.migrated, [id])
    assert.equal(existsSync(join(dir, `${id}.jsonl`)), true)
    assert.equal(existsSync(join(dir, `${id}.json`)), false)
    const store = new ChatSessionStore({ directory: dir, cwd: dir, now: () => NOW })
    const record = await store.load(id)
    assert.equal(record?.summary.name, 'Empty legacy chat')
    assert.equal(record?.summary.messageCount, 0)
    assert.deepEqual(record?.messages, [])
  })
})

test('bad JSON and an unsupported version are reported without deleting the originals', async () => {
  await withTemp(async (dir) => {
    writeFileSync(join(dir, 'broken-chat.json'), '{not json', 'utf8')
    writeFileSync(join(dir, 'old-version.json'), JSON.stringify({ version: 2, id: 'old-version', name: 'old' }), 'utf8')
    const result = await migrateLegacyChats({ chatsDirectory: dir, cwd: dir, now: () => NOW })
    assert.deepEqual(result.migrated, [])
    assert.deepEqual(result.failed.map((item) => item.id).sort(), ['broken-chat', 'old-version'])
    assert.equal(result.failed.some((item) => /not valid JSON/.test(item.reason)), true)
    assert.equal(result.failed.some((item) => /unsupported shape/.test(item.reason)), true)
    assert.deepEqual(readdirSync(dir).sort(), ['broken-chat.json', 'legacy-migration.log', 'old-version.json'])
    assert.equal(existsSync(join(dir, 'legacy')), false)
  })
})

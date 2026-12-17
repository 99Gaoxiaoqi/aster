/**
 * @kind regression
 *
 * Skill suggestions read both formats during the migration window: `.jsonl` through the shared
 * projection, top-level legacy `.json` while it is still waiting, never `legacy/` backups, and once
 * per chat id when both files exist.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { promptsFromPiChat, SkillSuggestions } from '../src/main/skill-suggestions.js'
import { ASTER_ROW_CUSTOM_TYPE } from '../src/shared/pi-chat-projection.js'

const NOW = 1792234000000

const jsonl = (lines: unknown[]): string => lines.map((line) => JSON.stringify(line)).join('\n') + '\n'

const session = (id: string, prompts: { text: string; site?: string; reference?: string; at: number }[]): string => {
  const entries: unknown[] = [{ type: 'session', version: 3, id, timestamp: new Date(prompts[0]?.at ?? NOW).toISOString(), cwd: 'C:/tmp' }]
  let parentId: string | null = null
  let count = 0
  const add = (type: string, timestamp: number, fields: Record<string, unknown>): void => {
    const entryId = `e${String(++count).padStart(8, '0')}`
    entries.push({ type, id: entryId, parentId, timestamp: new Date(timestamp).toISOString(), ...fields })
    parentId = entryId
  }
  add('session_info', prompts[0]?.at ?? NOW, { name: id })
  prompts.forEach((prompt, index) => {
    const userId = `u${index + 1}`
    add('message', prompt.at, { message: { role: 'user', content: `wire ${index + 1}`, timestamp: prompt.at } })
    add('custom', prompt.at, {
      customType: ASTER_ROW_CUSTOM_TYPE,
      data: {
        rowId: userId,
        role: 'user',
        displayText: prompt.text,
        startedAt: prompt.at,
        ...(prompt.site === undefined ? {} : { site: prompt.site }),
        ...(prompt.reference === undefined ? {} : { references: [{ title: 'Ref', url: prompt.reference }] })
      }
    })
    add('message', prompt.at + 50, {
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        api: 'openai-completions',
        provider: 'direct',
        model: 'gpt-test',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop',
        timestamp: prompt.at + 50
      }
    })
    add('custom', prompt.at + 50, { customType: ASTER_ROW_CUSTOM_TYPE, data: { rowId: `a${index + 1}`, role: 'assistant', status: 'done', startedAt: prompt.at + 50, endedAt: prompt.at + 60 } })
  })
  return jsonl(entries)
}

const legacyChat = (id: string, prompt: string, site: string): string =>
  JSON.stringify({
    id,
    messages: [
      { id: 'u1', role: 'user', text: prompt, site, startedAt: NOW - 2000 },
      { id: 'a1', role: 'assistant', text: 'done', startedAt: NOW - 1000 },
      { id: 'u2', role: 'user', text: prompt, site, startedAt: NOW - 900 },
      { id: 'a2', role: 'assistant', text: 'done again', startedAt: NOW - 800 }
    ]
  })

const withTemp = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-pi-suggestions-'))
  try {
    await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('promptsFromPiChat reads display text, site, references and reply anchors from JSONL', () => {
  const text = session('chat-jsonl', [
    { text: 'open the report', site: 'news.example.com', at: NOW - 2000 },
    { text: 'open the report', reference: 'https://news.example.com/a', at: NOW - 1000 }
  ])
  const prompts = promptsFromPiChat(text, 'chat-jsonl')
  assert.equal(prompts.length, 2)
  assert.equal(prompts[0]?.chatId, 'chat-jsonl')
  assert.equal(prompts[0]?.messageId, 'u1')
  assert.equal(prompts[0]?.replyId, 'a1')
  assert.equal(prompts[0]?.site, 'news.example.com')
  assert.equal(prompts[0]?.text, 'open the report')
  assert.equal(prompts[1]?.messageId, 'u2')
  assert.equal(prompts[1]?.replyId, 'a2')
  assert.equal(prompts[1]?.site, 'news.example.com')
  const fallback = promptsFromPiChat(text, 'file-stem')
  assert.equal(fallback[0]?.chatId, 'chat-jsonl')
})

test('the ledger counts JSONL and legacy JSON, ignores legacy/ backups and dedupes by chat id', async () => {
  await withTemp(async (dir) => {
    writeFileSync(
      join(dir, 'new-chat.jsonl'),
      session('new-chat', [
        { text: 'open the report', site: 'news.example.com', at: NOW - 2000 },
        { text: 'open the report', site: 'news.example.com', at: NOW - 1000 }
      ]),
      'utf8'
    )
    writeFileSync(join(dir, 'legacy-chat.json'), legacyChat('legacy-chat', 'summarize the report', 'legacy.example.com'), 'utf8')
    writeFileSync(
      join(dir, 'dup.jsonl'),
      session('dup', [
        { text: 'new format prompt', site: 'dup.example.com', at: NOW - 2000 },
        { text: 'new format prompt', site: 'dup.example.com', at: NOW - 1000 }
      ]),
      'utf8'
    )
    writeFileSync(join(dir, 'dup.json'), legacyChat('dup', 'old duplicate prompt', 'dup.example.com'), 'utf8')
    mkdirSync(join(dir, 'legacy'), { recursive: true })
    writeFileSync(join(dir, 'legacy', 'backup-chat.json'), legacyChat('backup-chat', 'do not count this', 'backup.example.com'), 'utf8')
    writeFileSync(join(dir, 'legacy', 'new-chat.json'), legacyChat('new-chat', 'do not count backup either', 'backup.example.com'), 'utf8')

    const ledger = new SkillSuggestions({ file: join(dir, 'suggestions.json'), chatsDirectory: dir, now: () => NOW })
    const view = await ledger.learn()
    const texts = view.offers.map((offer) => offer.text).sort()
    assert.deepEqual(texts, ['new format prompt', 'open the report', 'summarize the report'])
    assert.equal(view.pending, 3)
    assert.equal(texts.includes('old duplicate prompt'), false)
    assert.equal(texts.includes('do not count this'), false)
  })
})

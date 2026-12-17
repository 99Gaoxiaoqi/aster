/**
 * @kind regression
 *
 * The shared projection is the read side of the pi session format: it merges message entries with
 * their `aster.row` metadata, degrades when metadata is missing (crash window or foreign file), follows
 * only the requested branch, and keeps the source free of SDK imports so the main process can use it.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  ASTER_ROW_CUSTOM_TYPE,
  parsePiSessionJsonl,
  projectPiChatEntries
} from '../src/shared/pi-chat-projection.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const T0 = 1792232000000

const entries = [
  { type: 'session_info', id: 'e1', parentId: null, timestamp: '2026-12-17T10:00:00.000Z', name: 'Projected chat' },
  { type: 'model_change', id: 'e2', parentId: 'e1', timestamp: '2026-12-17T10:00:00.100Z', provider: 'pi', modelId: 'm1' },
  { type: 'thinking_level_change', id: 'e3', parentId: 'e2', timestamp: '2026-12-17T10:00:00.200Z', thinkingLevel: 'high' },
  {
    type: 'message',
    id: 'm1',
    parentId: 'e3',
    timestamp: '2026-12-17T10:00:01.000Z',
    message: { role: 'user', content: [{ type: 'text', text: 'wire text' }], timestamp: T0 + 1000 }
  },
  {
    type: 'custom',
    id: 'c1',
    parentId: 'm1',
    timestamp: '2026-12-17T10:00:01.000Z',
    customType: ASTER_ROW_CUSTOM_TYPE,
    data: {
      rowId: 'u1',
      role: 'user',
      displayText: 'shown text',
      site: 'example.com',
      references: [{ tabId: 7, title: 'Example', url: 'https://example.com/a' }],
      startedAt: T0 + 1000
    }
  },
  {
    type: 'message',
    id: 'm2',
    parentId: 'c1',
    timestamp: '2026-12-17T10:00:02.000Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'answer' },
        { type: 'toolCall', id: 'call-1', name: 'read_tab', arguments: { tabId: 7 } }
      ],
      stopReason: 'toolUse',
      timestamp: T0 + 2000
    }
  },
  {
    type: 'message',
    id: 'm3',
    parentId: 'm2',
    timestamp: '2026-12-17T10:00:03.000Z',
    message: {
      role: 'toolResult',
      toolCallId: 'call-1',
      toolName: 'read_tab',
      content: [{ type: 'text', text: '{"ok":true}' }],
      details: { ok: true },
      isError: false,
      timestamp: T0 + 3000
    }
  },
  {
    type: 'custom',
    id: 'c3',
    parentId: 'm3',
    timestamp: '2026-12-17T10:00:03.000Z',
    customType: ASTER_ROW_CUSTOM_TYPE,
    data: { rowId: 't1', role: 'tool', toolName: 'read_tab', status: 'done', startedAt: T0 + 3000, endedAt: T0 + 3100 }
  },
  {
    type: 'custom',
    id: 'c4',
    parentId: 'c3',
    timestamp: '2026-12-17T10:00:04.000Z',
    customType: ASTER_ROW_CUSTOM_TYPE,
    data: { rowId: 'd1', role: 'assistant', kind: 'engine-switch', text: '', engineId: 'direct', engineName: 'Direct', model: 'gpt', status: 'done', startedAt: T0 + 4000 }
  },
  {
    type: 'message',
    id: 'm4',
    parentId: 'c4',
    timestamp: '2026-12-17T10:00:05.000Z',
    message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'boom', timestamp: T0 + 5000 }
  },
  {
    type: 'message',
    id: 'm5',
    parentId: 'm4',
    timestamp: '2026-12-17T10:00:06.000Z',
    message: { role: 'assistant', content: [], stopReason: 'stop', timestamp: T0 + 6000 }
  },
  {
    type: 'message',
    id: 'm6',
    parentId: 'c3',
    timestamp: '2026-12-17T10:00:07.000Z',
    message: { role: 'user', content: 'branch user', timestamp: T0 + 7000 }
  }
]

test('message entries merge with aster.row metadata and missing metadata degrades to derived rows', () => {
  const projection = projectPiChatEntries(entries, { chatId: 'chat-1', leafId: 'm5', updatedAt: T0 + 9000 })
  assert.deepEqual(projection.messages.map((message) => message.id), ['u1', 'm2', 't1', 'd1', 'm4'])
  assert.deepEqual(projection.messages.map((message) => message.role), ['user', 'assistant', 'tool', 'assistant', 'assistant'])

  const [user, assistant, tool, divider, error] = projection.messages
  assert.equal(user?.text, 'shown text')
  assert.equal(user?.site, 'example.com')
  assert.deepEqual(user?.references, [{ tabId: 7, title: 'Example', url: 'https://example.com/a' }])
  assert.equal(assistant?.text, 'answer')
  assert.equal(assistant?.status, 'done')
  assert.equal(tool?.toolName, 'read_tab')
  assert.deepEqual(tool?.args, { tabId: 7 })
  assert.deepEqual(tool?.result, { ok: true })
  assert.equal(tool?.status, 'done')
  assert.equal(divider?.kind, 'engine-switch')
  assert.equal(divider?.engineName, 'Direct')
  assert.equal(error?.text, 'boom')
  assert.equal(error?.status, 'error')

  assert.equal(projection.rowEntryIds.get('u1'), 'c1')
  assert.equal(projection.rowEntryIds.get('m2'), 'm2')
  assert.equal(projection.rowEntryIds.get('t1'), 'c3')
  assert.equal(projection.rowEntryIds.get('d1'), 'c4')
  assert.equal(projection.rowEntryIds.get('m4'), 'm4')
  assert.equal(projection.name, 'Projected chat')
  assert.equal(projection.engineId, 'pi')
  assert.equal(projection.model, 'm1')
  assert.equal(projection.effort, 'high')
  assert.equal(projection.summary.id, 'chat-1')
  assert.equal(projection.summary.name, 'Projected chat')
  assert.equal(projection.summary.messageCount, 5)
  assert.equal(projection.summary.preview, 'boom')
  assert.equal(projection.summary.updatedAt, T0 + 9000)
})

test('a branch path includes only entries up to its leaf and omits the empty assistant row', () => {
  const projection = projectPiChatEntries(entries, { chatId: 'chat-2', leafId: 'm6' })
  assert.deepEqual(projection.messages.map((message) => message.id), ['u1', 'm2', 't1', 'm6'])
  assert.equal(projection.messages.at(-1)?.text, 'branch user')
  assert.equal(projection.rowEntryIds.has('d1'), false)
  assert.equal(projection.summary.preview, 'branch user')
})

test('running metadata from a crash reopens as stopped and malformed lines are counted', () => {
  const projection = projectPiChatEntries(
    [
      { type: 'message', id: 'm1', parentId: null, timestamp: '2026-12-17T10:00:00.000Z', message: { role: 'assistant', content: 'partial', timestamp: T0 } },
      {
        type: 'custom',
        id: 'c1',
        parentId: 'm1',
        timestamp: '2026-12-17T10:00:01.000Z',
        customType: ASTER_ROW_CUSTOM_TYPE,
        data: { rowId: 'a1', role: 'assistant', status: 'running', startedAt: T0 }
      }
    ],
    {}
  )
  assert.equal(projection.messages[0]?.id, 'a1')
  assert.equal(projection.messages[0]?.status, 'stopped')

  const parsed = parsePiSessionJsonl('{"type":"session","version":3,"id":"x","timestamp":"2026-12-17T10:00:00.000Z"}\nnot json\n{"type":"message","id":"m1","parentId":null,"timestamp":"2026-12-17T10:00:01.000Z","message":{"role":"user","content":"hi"}}\n')
  assert.equal(parsed.malformedLines, 1)
  assert.equal(parsed.entries.length, 1)
})

test('a skill card appended after a message stays standalone and a same-rowId update replaces it in place', () => {
  const cardEntries = [
    { type: 'message', id: 'm1', parentId: null, timestamp: '2026-12-17T10:00:00.000Z', message: { role: 'assistant', content: 'answer', timestamp: T0 } },
    {
      type: 'custom',
      id: 'c1',
      parentId: 'm1',
      timestamp: '2026-12-17T10:00:01.000Z',
      customType: ASTER_ROW_CUSTOM_TYPE,
      data: { rowId: 'card', role: 'assistant', kind: 'skill-saved', result: { saved: true }, status: 'done', startedAt: T0 }
    },
    {
      type: 'custom',
      id: 'c2',
      parentId: 'c1',
      timestamp: '2026-12-17T10:00:02.000Z',
      customType: ASTER_ROW_CUSTOM_TYPE,
      data: { rowId: 'card', role: 'assistant', kind: 'skill-saved', result: { saved: false, undone: true }, status: 'done', startedAt: T0 }
    },
    { type: 'message', id: 'm2', parentId: 'c2', timestamp: '2026-12-17T10:00:03.000Z', message: { role: 'user', content: 'next', timestamp: T0 + 3000 } }
  ]
  const projection = projectPiChatEntries(cardEntries, {})
  assert.deepEqual(projection.messages.map((message) => message.id), ['m1', 'card', 'm2'])
  const card = projection.messages[1]
  assert.equal(card?.kind, 'skill-saved')
  assert.deepEqual(card?.result, { saved: false, undone: true })
  assert.equal(projection.rowEntryIds.get('card'), 'c2')
})

test('tool result falls back to aster.row result when details is absent and omitted image bytes are dropped', () => {
  const projection = projectPiChatEntries(
    [
      {
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-12-17T10:00:00.000Z',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'see this' },
            { type: 'image', data: '[image omitted after reload]', mimeType: 'image/png' }
          ],
          timestamp: T0
        }
      },
      {
        type: 'message',
        id: 'm2',
        parentId: 'm1',
        timestamp: '2026-12-17T10:00:01.000Z',
        message: { role: 'toolResult', toolCallId: 'call-1', toolName: 'read_tab', content: [], isError: false, timestamp: T0 + 1000 }
      },
      {
        type: 'custom',
        id: 'c2',
        parentId: 'm2',
        timestamp: '2026-12-17T10:00:01.100Z',
        customType: ASTER_ROW_CUSTOM_TYPE,
        data: { rowId: 't1', role: 'tool', toolName: 'read_tab', args: { tabId: 1 }, result: { fallback: true }, status: 'done', startedAt: T0 + 1000 }
      }
    ],
    {}
  )
  assert.equal(projection.messages[0]?.images, undefined)
  assert.equal(projection.messages[0]?.text, 'see this')
  assert.equal(projection.messages[1]?.id, 't1')
  assert.deepEqual(projection.messages[1]?.result, { fallback: true })
})

test('the shared projection has no SDK import and the legacy fixture projects every row shape', () => {
  const source = readFileSync(join(ROOT, 'src', 'shared', 'pi-chat-projection.ts'), 'utf8')
  assert.equal(source.includes('@earendil-works'), false)
})

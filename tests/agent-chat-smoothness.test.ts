/**
 * @kind regression
 *
 * The transcript's typing path and the streaming path share one rule: work that does not change the
 * words on screen must not run again. This file pins the three pieces that used to redo that work on
 * every keystroke and every 33 ms agent snapshot:
 *
 *   1. Enter inside an IME composition belongs to the candidate window, not to `submit`.
 *   2. An unchanged message keeps its object identity (and memo), a collapsed tool row does not
 *      pretty-print its arguments or result.
 *   3. Typing remembers the draft without cloning it and writes storage once typing pauses; a send or
 *      an unmount flushes instead of losing the text.
 *
 * The component wiring itself is asserted against the source (the panel needs a browser store and an IPC
 * bridge to render); the rules inside are tested as behaviour above it.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { composerKeyIntent } from '../src/renderer/src/composer-keys.js'
import { stabilizeMessages } from '../src/renderer/src/message-stability.js'
import { rowOf } from '../src/renderer/src/tool-row-model.js'
import {
  DRAFT_PERSIST_DELAY_MS,
  clearDraft,
  createDraftPersister,
  draftKey,
  emptyDraft,
  loadDraft,
  parseDraft,
  saveDraft,
  scheduleDraftSave,
  type ComposerDraft,
  type DraftStorage
} from '../src/renderer/src/agent-draft.js'
import type { AgentMessage } from '../src/shared/types.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

const memoryStorage = (): DraftStorage & { readonly entries: Map<string, string> } => {
  const entries = new Map<string, string>()
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value)
    }
  }
}

interface FakeTimer {
  readonly id: number
  readonly fn: () => void
  readonly ms: number
}

const fakeTimers = (): {
  readonly timers: { setTimeout: (fn: () => void, ms: number) => number; clearTimeout: (handle: unknown) => void }
  readonly pending: Map<number, FakeTimer>
  readonly delays: number[]
  fire(): void
} => {
  let next = 1
  const pending = new Map<number, FakeTimer>()
  const delays: number[] = []
  return {
    pending,
    delays,
    timers: {
      setTimeout: (fn, ms) => {
        const id = next
        next += 1
        delays.push(ms)
        pending.set(id, { id, fn, ms })
        return id
      },
      clearTimeout: (handle) => {
        pending.delete(handle as number)
      }
    },
    fire: () => {
      for (const entry of [...pending.values()]) {
        pending.delete(entry.id)
        entry.fn()
      }
    }
  }
}

const keyEvent = (overrides: Partial<{ key: string; shiftKey: boolean; altKey: boolean; keyCode: number; isComposing: boolean }> = {}) => ({
  key: overrides.key ?? 'Enter',
  shiftKey: overrides.shiftKey ?? false,
  altKey: overrides.altKey ?? false,
  keyCode: overrides.keyCode ?? 13,
  nativeEvent: { isComposing: overrides.isComposing ?? false }
})

const toolCall = (overrides: Partial<AgentMessage> = {}): AgentMessage => ({
  id: 't1',
  role: 'tool',
  text: '',
  toolName: 'read_tab',
  startedAt: 1000,
  endedAt: 1250,
  status: 'done',
  ...overrides
})

// ---------------------------------------------------------------------------------------------
// 1. IME guard
// ---------------------------------------------------------------------------------------------

test('Enter while an IME is composing confirms the candidate instead of sending', () => {
  assert.equal(composerKeyIntent(keyEvent({ isComposing: true })), null, 'composing Enter must not send')
  assert.equal(composerKeyIntent(keyEvent({ isComposing: true, altKey: true })), null, 'nor follow up')
  assert.equal(composerKeyIntent(keyEvent({ keyCode: 229 })), null, 'the confirming press reports keyCode 229')
})

test('Enter outside a composition still sends, Alt+Enter follows up, Shift+Enter keeps a newline', () => {
  assert.equal(composerKeyIntent(keyEvent()), 'send')
  assert.equal(composerKeyIntent(keyEvent({ altKey: true })), 'followUp')
  assert.equal(composerKeyIntent(keyEvent({ shiftKey: true })), null)
  assert.equal(composerKeyIntent(keyEvent({ key: 'a' })), null)
})

test('the panel routes its key handler through the guard', () => {
  const panel = read('src/renderer/src/agent-panel.tsx')
  assert.match(panel, /const intent = composerKeyIntent\(event\)/, 'onKeyDown no longer asks the guard')
  assert.match(panel, /if \(intent === null\) return/, 'the guard result must stop the handler before preventDefault/submit')
  assert.match(panel, /submit\(intent === 'followUp' \? 'followUp' : undefined\)/, 'steer/follow-up split changed')
})

// ---------------------------------------------------------------------------------------------
// 2. Message identity and memo boundaries
// ---------------------------------------------------------------------------------------------

const messageSnapshot = (): Array<{ id: string; [key: string]: unknown }> => [
  { id: 'm1', role: 'user', text: 'compare these two pages' },
  { id: 'm2', role: 'assistant', text: 'Here is what I found so far' },
  { id: 'm3', role: 'tool', toolName: 'read_tab', status: 'done', args: { tabId: 7 }, result: { title: 'Example' } }
]

test('a structured clone keeps the old object for unchanged messages and replaces only the live one', () => {
  const first = stabilizeMessages([], messageSnapshot())
  const snapshot = structuredClone(first) as Array<{ id: string; [key: string]: unknown }>
  snapshot[1]!.text = 'Here is what I found so far, and one more sentence'
  const second = stabilizeMessages(first, snapshot)

  assert.equal(second[0], first[0], 'an untouched message keeps its identity, so its memo skips')
  assert.equal(second[2], first[2], 'nested args/result are compared by content, not by reference')
  assert.notEqual(second[1], first[1], 'the message whose text changed must re-render')

  const changed = second.filter((message, index) => message !== first[index]).length
  assert.equal(changed, 1, 'exactly the streamed message is new; every other message reuses its object')
})

test('a reordered or replaced transcript does not reuse the wrong object', () => {
  const first = stabilizeMessages([], [
    { id: 'a', text: 'same words' },
    { id: 'b', text: 'other' }
  ])
  const swapped = stabilizeMessages(first, [
    { id: 'b', text: 'same words' },
    { id: 'a', text: 'same words' }
  ])
  assert.equal(swapped[0]?.id, 'b')
  assert.notEqual(swapped[0], first[0], 'a different id must not inherit the object at that index')
})

test('the stream memoises at both boundaries and react-markdown gets module constants', () => {
  const stream = read('src/renderer/src/agent-message-stream.tsx')
  assert.match(stream, /export const MessageStream = memo\(MessageStreamImpl\)/, 'MessageStream must be memoised')
  assert.match(stream, /const MessageView = memo\(function MessageView/, 'each message must be its own memo component')
  assert.match(stream, /stabilizeMessages\(previous\.current, messages\)/, 'the stream must reuse unchanged message objects')
  assert.match(stream, /const REMARK_PLUGINS = \[remarkGfm\]/, 'remark plugins must be a module-level constant')
  assert.match(stream, /const MARKDOWN_COMPONENTS = \{ td: MarkdownTableCell, th: MarkdownTableHeader \}/)
  assert.match(stream, /remarkPlugins=\{REMARK_PLUGINS\}/)
  assert.match(stream, /components=\{MARKDOWN_COMPONENTS\}/)
  assert.equal(/remarkPlugins=\{\[/.test(stream), false, 'no fresh plugin array inside render')
})

test('the panel hands the stream stable props, so draft typing does not invalidate it', () => {
  const panel = read('src/renderer/src/agent-panel.tsx')
  assert.match(panel, /onState=\{setAgent\}/, 'a fresh inline onState arrow per render would defeat memo(MessageStream)')
  assert.match(panel, /onError=\{setActionError\}/)
  assert.match(panel, /onDismissSuggestions=\{setSuggestions\}/, 'a fresh inline arrow per render would defeat memo(MessageStream)')
  assert.match(panel, /const branchFrom = useCallback\(/, 'branchFrom must keep one identity across renders')
  assert.match(panel, /onBranch=\{branchFrom\}/)
})

test('tool rows are memoised and only format their detail while open', () => {
  const source = read('src/renderer/src/tool-row.tsx')
  assert.match(source, /export const ToolRow = memo\(ToolRowImpl\)/)
  assert.match(source, /export const PersistedToolRow = memo\(PersistedToolRowImpl\)/)
  assert.match(source, /rowOf\(message, t, expanded\)/, 'the folded state must decide whether detail is formatted')
})

test('a collapsed tool row does not pretty-print its arguments or result', () => {
  const call = toolCall({ args: { tabId: 7 }, result: { title: 'Example', text: 'x'.repeat(50) } })
  const original = JSON.stringify
  let calls = 0
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
    calls += 1
    return original(...args)
  }) as typeof JSON.stringify
  try {
    const collapsed = rowOf(call, undefined, false)
    assert.equal(calls, 0, 'a collapsed row must not run JSON.stringify over args/result')
    assert.equal(collapsed.detail.args, null)
    assert.equal(collapsed.detail.result, null)
    assert.equal(collapsed.hasDetail, true, 'the row still knows it has detail to show once opened')
    assert.equal(collapsed.statusLine, 'done', 'the summary line is still decided')

    const open = rowOf(call, undefined, true)
    assert.ok(calls >= 2, 'an open row formats args and result')
    assert.match(open.detail.args ?? '', /"tabId": 7/)
    assert.match(open.detail.result ?? '', /"title": "Example"/)
  } finally {
    JSON.stringify = original
  }
})

test('rowOf keeps its old default: callers that do not pass withDetail still get the detail', () => {
  const row = rowOf(toolCall({ args: { tabId: 7 }, result: { ok: true } }))
  assert.match(row.detail.args ?? '', /"tabId": 7/)
  assert.match(row.detail.result ?? '', /"ok": true/)
})

// ---------------------------------------------------------------------------------------------
// 3. Draft persistence: no clone on the typing path, debounce, flush
// ---------------------------------------------------------------------------------------------

test('draft persistence is debounced: one write after the pause, last draft wins, delay is 150-300 ms', () => {
  assert.ok(DRAFT_PERSIST_DELAY_MS >= 150 && DRAFT_PERSIST_DELAY_MS <= 300, `delay ${DRAFT_PERSIST_DELAY_MS} outside the agreed range`)
  const store = memoryStorage()
  const clock = fakeTimers()
  const persister = createDraftPersister({ timers: clock.timers })

  persister.schedule('chat-a', { ...emptyDraft(), text: 'h' }, store)
  persister.schedule('chat-a', { ...emptyDraft(), text: 'he' }, store)
  persister.schedule('chat-a', { ...emptyDraft(), text: 'hel' }, store)

  assert.equal(store.entries.size, 0, 'nothing hits storage while the person is still typing')
  assert.equal(clock.pending.size, 1, 'each keystroke resets the single trailing timer')
  assert.equal(clock.delays[0], DRAFT_PERSIST_DELAY_MS)

  clock.fire()
  assert.equal(clock.pending.size, 0)
  assert.equal(parseDraft(store.getItem(draftKey('chat-a'))).text, 'hel', 'only the latest draft is written')
})

test('flush writes a pending draft immediately (the unmount path) and clears its timer', () => {
  const store = memoryStorage()
  const clock = fakeTimers()
  const persister = createDraftPersister({ timers: clock.timers })
  persister.schedule('chat-b', { ...emptyDraft(), text: 'half typed' }, store)
  persister.flush()

  assert.equal(clock.pending.size, 0, 'flush must not leave a timer that would write twice')
  assert.equal(parseDraft(store.getItem(draftKey('chat-b'))).text, 'half typed')
})

test('cancel drops a pending write (a send replaces the draft before the pause ends)', () => {
  const store = memoryStorage()
  const clock = fakeTimers()
  const persister = createDraftPersister({ timers: clock.timers })
  persister.schedule('chat-c', { ...emptyDraft(), text: 'old text' }, store)
  persister.cancel('chat-c')
  persister.schedule('chat-c', { ...emptyDraft(), text: '' }, store)
  clock.fire()
  assert.equal(parseDraft(store.getItem(draftKey('chat-c'))).text, '')
})

test('the typing path remembers without structuredClone and storage waits for the pause', () => {
  const store = memoryStorage()
  const draft: ComposerDraft = {
    ...emptyDraft(),
    text: 'typed',
    images: [{ id: 'i1', name: 'shot.png', mediaType: 'image/png', data: 'A'.repeat(64) }]
  }
  const original = globalThis.structuredClone
  let clones = 0
  globalThis.structuredClone = <T>(value: T): T => {
    clones += 1
    return original(value)
  }
  try {
    scheduleDraftSave('chat-smooth-typing', draft, store)
  } finally {
    globalThis.structuredClone = original
  }
  assert.equal(clones, 0, 'scheduleDraftSave must not clone the whole draft (including image bytes)')
  assert.equal(store.entries.size, 0, 'localStorage is not touched on the keystroke path')
  assert.equal(loadDraft('chat-smooth-typing', store).text, 'typed', 'memory already has the latest text')
  clearDraft('chat-smooth-typing', store)
})

test('saveDraft writes through synchronously: the chat-switch and unmount path cannot wait for a debounce', () => {
  const store = memoryStorage()
  saveDraft('chat-d', { ...emptyDraft(), text: 'before send' }, store)
  assert.equal(parseDraft(store.getItem(draftKey('chat-d'))).text, 'before send')
  saveDraft('chat-d', emptyDraft(), store)
  assert.equal(parseDraft(store.getItem(draftKey('chat-d'))).text, '', 'the sent draft is cleared in storage')
})

test('the panel types through scheduleDraftSave and keeps saveDraft for chat switches and unmount', () => {
  const panel = read('src/renderer/src/agent-panel.tsx')
  const commit = panel.slice(panel.indexOf('const commitDraft ='), panel.indexOf('// A different conversation is a different draft'))
  assert.match(commit, /scheduleDraftSave\(chatKeyRef\.current, next, storage\)/, 'commitDraft must take the debounced path')
  assert.equal(commit.includes('saveDraft('), false, 'commitDraft must not call the cloning saveDraft on every keystroke')
  assert.match(panel, /useEffect\(\s*\(\) => \(\) => \{\s*saveDraft\(chatKeyRef\.current, draftRef\.current, storage\)/, 'unmount still flushes the latest draft')
})

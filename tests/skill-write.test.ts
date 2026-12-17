/**
 * @kind regression
 *
 * #209 moved the skill write pipeline out of the Electron entry point. The move is only safe if the
 * write still has the same lifecycle: claim the exclusive gate, own one run, stop publishing if that
 * run is superseded, write through the store, then publish one card and start the queue again.
 *
 * These tests drive the module with a fake host, a real ChatStore on a temporary folder, and a real
 * skill store. The fake host records every outward call; the temporary folders make the saved file and
 * the card the things actually inspected, not only the return value.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { PiChatRecord } from '../src/agent/pi/chat-sessions'
import { createSkillStore } from '../src/agent/skill-store'
import { createSkillWrite, type SkillWriteHost } from '../src/agent/skill-write'
import { attachChat, exclusiveConflict } from '../src/agent/session-owner'
import { session } from '../src/agent/session-state'
import type { AgentState } from '../src/shared/types'

type WriterInput = {
  conversation: string
  existing: string
  conversationId: string
  signal: AbortSignal
  answer: string | undefined
}

type Harness = {
  root: string
  skills: string
  target: PiChatRecord
  other: PiChatRecord
  host: SkillWriteHost
  pipeline: ReturnType<typeof createSkillWrite>
  writes: { endRun: number; controllers: number; effort: boolean[]; emit: number; persist: number; continueQueue: number; select: string[] }
  inputs: WriterInput[]
  setResponse(response: (input: WriterInput) => Promise<unknown> | unknown): void
  setSkillsDirectory(next: string): void
}

const user = { id: 'user-1', role: 'user' as const, text: 'Build the weekly report from these tabs.', startedAt: 1 }
const assistant = { id: 'assistant-1', role: 'assistant' as const, text: 'Here is the report.', startedAt: 2 }

function harness(): Harness {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-skill-write-'))
  const skills = path.join(root, 'skills')
  const chats = path.join(root, 'chats')
  mkdirSync(skills, { recursive: true })
  mkdirSync(chats, { recursive: true })
  let liveSkills = skills

  const makeRecord = (id: string, name: string, messages: PiChatRecord['messages']): PiChatRecord => ({
    id,
    filePath: path.join(chats, `${id}.jsonl`),
    readOnly: false,
    messages,
    summary: { id, name, createdAt: 1, updatedAt: 1, messageCount: messages.length },
    manager: null,
    entries: [],
    leafId: null,
    rowEntryIds: new Map()
  })
  const target = makeRecord('target', 'Target chat', [user, assistant])
  const other = makeRecord('other', 'Other chat', [{ id: 'other-user', role: 'user', text: 'Other work.', startedAt: 1 }])
  const records = new Map([[target.id, target], [other.id, other]])
  session.chats = { directory: () => chats, load: (id) => (records.get(id) ?? null) as unknown as import('../src/agent/chat-store').ChatRecord | null }
  attachChat(other)
  let response: (input: WriterInput) => Promise<unknown> | unknown = () => ({
    skill: { name: 'Weekly Report', instructions: '# Weekly report\n\nRead the tabs and write the summary.' }
  })
  let controller = new AbortController()
  const writes = { endRun: 0, controllers: 0, effort: [] as boolean[], emit: 0, persist: 0, continueQueue: 0, select: [] as string[] }
  const inputs: WriterInput[] = []
  const skillStore = createSkillStore(() => liveSkills)
  const host: SkillWriteHost = {
    endCurrentRun: () => {
      writes.endRun += 1
      session.generation += 1
      session.generationToken = session.generation.toString()
    },
    startAbortController: () => {
      writes.controllers += 1
      controller = new AbortController()
      return controller.signal
    },
    setEffortAdjusted: (adjusted) => writes.effort.push(adjusted),
    emitState: () => {
      writes.emit += 1
    },
    persistChat: () => {
      writes.persist += 1
      if (session.chat) session.chat.messages = session.transcript
    },
    currentState: () => ({ status: session.status, messages: structuredClone(session.transcript) }) as AgentState,
    continueQueue: () => {
      writes.continueQueue += 1
    },
    selectForChat: (record) => {
      writes.select.push(record.id)
    },
    store: skillStore,
    turns: {
      skillWriter: async (input) => {
        inputs.push(input)
        return await response(input)
      }
    }
  }
  return {
    root,
    skills,
    target,
    other,
    host,
    pipeline: createSkillWrite(host),
    writes,
    inputs,
    setResponse: (next) => {
      response = next
    },
    setSkillsDirectory: (next) => {
      liveSkills = next
    }
  }
}

function restore(saved: Record<string, unknown>, root: string): void {
  Object.assign(session, saved)
  rmSync(root, { recursive: true, force: true })
}

function saveSession(): Record<string, unknown> {
  return {
    chats: session.chats,
    chat: session.chat,
    transcript: session.transcript,
    status: session.status,
    generation: session.generation,
    generationToken: session.generationToken,
    queue: session.queue,
    selectionRevision: session.selectionRevision
  }
}

test('a write that changes its live skills directory still saves under the locked directory', async () => {
  const saved = saveSession()
  const h = harness()
  try {
    const moved = path.join(h.root, 'moved-skills')
    mkdirSync(moved, { recursive: true })
    h.setResponse(() => {
      h.setSkillsDirectory(moved)
      return { skill: { name: 'Pinned directory', instructions: '# Stay put' } }
    })

    const result = await h.pipeline.writeFromChat(h.target.id)
    const card = result.messages?.at(-1)?.result as { name?: string }
    const folder = card.name as string
    assert.equal(existsSync(path.join(h.skills, folder, 'SKILL.md')), true, 'the file must land where the lock was taken')
    assert.equal(existsSync(path.join(moved, folder, 'SKILL.md')), false, 'a later getter value must not move the save')
  } finally {
    restore(saved, h.root)
  }
})

test('a saved write lands one card, switches to its chat and reopens the gate', async () => {
  const saved = saveSession()
  const h = harness()
  try {
    const result = await h.pipeline.writeFromChat(h.target.id)
    const card = result.messages?.at(-1)
    assert.equal(card?.kind, 'skill-saved', 'the write must leave its saved card')
    assert.equal(session.chat?.id, h.target.id, 'the write must bring its own chat on screen')
    assert.deepEqual(h.writes.select, [h.target.id], 'the host must be told which chat became current')
    assert.equal(h.writes.continueQueue, 1, 'the next queued turn starts after the card lands')
    assert.equal(h.writes.endRun, 1, 'the write owns one new run token')
    assert.deepEqual(h.writes.effort, [false], 'the negotiated-effort flag is reset for the new run')
    assert.equal(exclusiveConflict('skill-edit'), null, 'the write gate is released when the run settles')
    assert.equal(h.inputs[0]?.conversation.includes('Build the weekly report'), true, 'the writer receives the transcript')
    const resultCard = card?.result as { name?: string; action?: string }
    assert.equal(resultCard.action, 'created')
    assert.equal(typeof resultCard.name, 'string')
    const text = readFileSync(path.join(h.skills, resultCard.name as string, 'SKILL.md'), 'utf8')
    assert.match(text, /# Weekly report/)
  } finally {
    restore(saved, h.root)
  }
})

test('a question outcome writes no file and puts one answerable card in the transcript', async () => {
  const saved = saveSession()
  const h = harness()
  try {
    h.setResponse(() => ({ question: { text: '  What cadence?  ', suggested: '  weekly  ' } }))
    const result = await h.pipeline.writeFromChat(h.target.id)
    const card = result.messages?.at(-1)
    assert.equal(card?.kind, 'skill-question')
    assert.deepEqual(card?.result, { question: 'What cadence?', suggested: 'weekly' })
    assert.equal(h.inputs.length, 1)
    assert.equal(h.writes.continueQueue, 1, 'the next queued turn still starts after a question card')
    assert.equal(session.status, 'idle', 'a question card leaves the session idle while it waits')
  } finally {
    restore(saved, h.root)
  }
})

test('answering a question appends the answer and continues the same write pipeline', async () => {
  const saved = saveSession()
  const h = harness()
  try {
    attachChat(h.target)
    session.transcript = [
      ...h.target.messages,
      {
        id: 'question-1',
        role: 'assistant',
        text: '',
        startedAt: 3,
        kind: 'skill-question',
        status: 'done',
        endedAt: 3,
        result: { question: 'What cadence?', suggested: 'weekly' }
      }
    ]
    h.setResponse(() => ({ skill: { name: 'Weekly Report', instructions: '# Follow up' } }))
    const result = await h.pipeline.answerQuestion('question-1', '  weekly  ')
    assert.equal(h.inputs[0]?.answer, 'weekly', 'the trimmed answer reaches the writer')
    const lastUser = result.messages?.filter((message) => message.role === 'user').at(-1)
    assert.equal(lastUser?.text, 'weekly')
    assert.equal(result.messages?.at(-1)?.kind, 'skill-saved')
  } finally {
    restore(saved, h.root)
  }
})

test('editing a saved card writes the card body through the store and marks the card', async () => {
  const saved = saveSession()
  const h = harness()
  try {
    const folder = 'weekly-report'
    mkdirSync(path.join(h.skills, folder), { recursive: true })
    writeFileSync(path.join(h.skills, folder, 'SKILL.md'), 'old body\n', 'utf8')
    attachChat(h.target)
    session.transcript = [
      ...h.target.messages,
      {
        id: 'saved-1',
        role: 'assistant',
        text: '',
        startedAt: 4,
        kind: 'skill-saved',
        status: 'done',
        endedAt: 4,
        result: { action: 'created', name: folder, content: 'old body\n', previous: null }
      }
    ]
    const result = await h.pipeline.editCard('saved-1', 'new body')
    const file = readFileSync(path.join(h.skills, folder, 'SKILL.md'), 'utf8')
    assert.equal(file, 'new body\n', 'the store owns the final newline')
    assert.equal((result.messages?.at(-1)?.result as { edited?: boolean }).edited, true)
  } finally {
    restore(saved, h.root)
  }
})

test('a write stopped while the model is answering publishes nothing', async () => {
  const saved = saveSession()
  const h = harness()
  try {
    let release: ((value: unknown) => void) | undefined
    h.setResponse(() => new Promise((resolve) => { release = resolve }))
    const running = h.pipeline.writeFromChat(h.target.id)
    for (let waited = 0; waited < 100 && h.inputs.length === 0; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(h.inputs.length, 1, 'the fake writer must be in flight')
    session.generation += 1
    session.generationToken = session.generation.toString()
    release?.({ skill: { name: 'Late write', instructions: '# Must not publish' } })
    const result = await running
    assert.equal(result.messages?.some((message) => message.kind === 'skill-saved'), false, 'a stopped write publishes nothing')
    assert.deepEqual(readdirSync(h.skills), [], 'a stopped write must not land the late file either')
  } finally {
    restore(saved, h.root)
  }
})

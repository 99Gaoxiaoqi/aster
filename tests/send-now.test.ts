/**
 * @kind regression
 *
 * "Send now" waits while it stops the running reply, and the agent looks idle during that wait. This
 * test drives that window with a controllable stop: two send-nows, then a send-now with a prompt typed
 * during the window. Before the generation check in `src/agent/send-now.ts`, the first send-now resumed
 * after the wait and started its message on top of the newer run - one message ran, the other was
 * silently gone.
 *
 * The agent process itself is not built here: the interleaving is the behavior under test, and it is
 * carried by the plain interface `SendNowHost`, not by Electron. The double keeps the queue and the
 * generation counter real enough to assert order and loss.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { enqueueMessage, requeueMessage, type QueueItem } from '../src/agent/message-queue'
import { sendQueuedNow, type SendNowHost } from '../src/agent/send-now'
import type { AgentRunStatus, PromptRequest } from '../src/shared/types'

interface FakeState {
  status: AgentRunStatus
  started: string[]
}

class FakeAgent implements SendNowHost<FakeState> {
  items: QueueItem[] = []
  runStatus: AgentRunStatus = 'idle'
  generationCount = 0
  started: string[] = []
  private stopDone: (() => void) | null = null
  private stopGate: Promise<void> | null = null

  queue(): readonly QueueItem[] {
    return this.items
  }

  setQueue(items: QueueItem[]): void {
    this.items = items
  }

  status(): AgentRunStatus {
    return this.runStatus
  }

  generation(): number {
    return this.generationCount
  }

  beginStop(): number {
    this.generationCount += 1
    this.runStatus = 'idle'
    const gate = Promise.withResolvers<void>()
    this.stopGate = gate.promise
    this.stopDone = gate.resolve
    return this.generationCount
  }

  async settleStop(): Promise<void> {
    await this.stopGate
    this.stopGate = null
  }

  start(request: PromptRequest): void {
    this.generationCount += 1
    this.runStatus = 'running'
    this.started.push(request.text)
  }

  /** What `continueQueue()` does: start the oldest message only while nothing is running. */
  resumeQueue(): void {
    if (this.runStatus !== 'idle') return
    const next = this.items[0]
    if (!next) return
    this.items = this.items.slice(1)
    this.start(next.request)
  }

  emit(): void {}

  state(): FakeState {
    return { status: this.runStatus, started: this.started }
  }

  /** What `run()` does when a reply finishes normally: go idle, then start the oldest queued message. */
  finishRun(): void {
    this.runStatus = 'idle'
    this.resumeQueue()
  }

  /** What `beginPrompt` does with a message typed while a reply is running. */
  prompt(request: PromptRequest): void {
    if (this.runStatus === 'running' || this.runStatus === 'starting') {
      this.items = enqueueMessage(this.items, request).items
      return
    }
    this.start(request)
  }

  releaseStop(): void {
    this.stopDone?.()
    this.stopDone = null
  }
}

test('two send-nows inside the stop window answer both messages instead of losing the first', async () => {
  const agent = new FakeAgent()
  agent.runStatus = 'running'
  const first = enqueueMessage(agent.items, { text: 'first' })
  const second = enqueueMessage(first.items, { text: 'second' })
  agent.items = second.items

  const answeringFirst = sendQueuedNow(agent, first.item.id)
  assert.equal(agent.runStatus, 'idle', 'the first send-now is inside its stop wait')

  await sendQueuedNow(agent, second.item.id)
  assert.deepEqual(agent.started, ['second'], 'the second press starts its message during the wait')

  agent.releaseStop()
  await answeringFirst
  assert.deepEqual(agent.started, ['second'], 'the first send-now must not start over the newer run')
  assert.deepEqual(
    agent.items.map((entry) => entry.request.text),
    ['first'],
    'the first message is back in the queue, not silently dropped'
  )

  agent.finishRun()
  assert.deepEqual(agent.started, ['second', 'first'], 'the newer run finishing answers the queued message')
  assert.deepEqual(agent.items, [])
})

test('a prompt typed during the stop window runs first and keeps the pressed message queued', async () => {
  const agent = new FakeAgent()
  agent.runStatus = 'running'
  const queued = enqueueMessage(agent.items, { text: 'queued' })
  agent.items = queued.items

  const answeringQueued = sendQueuedNow(agent, queued.item.id)
  assert.equal(agent.runStatus, 'idle')

  agent.prompt({ text: 'typed' })
  assert.deepEqual(agent.started, ['typed'])

  agent.releaseStop()
  await answeringQueued
  assert.deepEqual(agent.started, ['typed'])
  assert.deepEqual(
    agent.items.map((entry) => entry.request.text),
    ['queued']
  )

  agent.finishRun()
  assert.deepEqual(agent.started, ['typed', 'queued'])
})

test('a competing run that already finished during the stop wait still answers the pressed message', async () => {
  const agent = new FakeAgent()
  agent.runStatus = 'running'
  const queued = enqueueMessage(agent.items, { text: 'pressed' })
  agent.items = queued.items

  const answering = sendQueuedNow(agent, queued.item.id)
  assert.equal(agent.runStatus, 'idle', 'the send-now is inside its stop wait')

  // A prompt typed in the window starts, runs, and finishes before the stop settles. The send-now
  // had already taken its message out of the queue, so `finishRun` had nothing to continue.
  agent.prompt({ text: 'typed' })
  agent.finishRun()
  assert.deepEqual(agent.started, ['typed'])
  assert.deepEqual(agent.items, [], 'the pressed message is still out of the queue during the wait')

  agent.releaseStop()
  await answering
  assert.deepEqual(agent.started, ['typed', 'pressed'], 'the requeued message has no later event to wait for')
  assert.deepEqual(agent.items, [])
})

test('a requeued message keeps its arrival position ahead of messages that arrived later', () => {
  const first = enqueueMessage([], { text: 'first' }, 1_000)
  const second = enqueueMessage(first.items, { text: 'second' }, 2_000)
  const third = enqueueMessage(second.items, { text: 'third' }, 3_000)

  const restored = requeueMessage([first.item, third.item], second.item)
  assert.deepEqual(
    restored.map((entry) => entry.request.text),
    ['first', 'second', 'third']
  )
})

test('send now for a message that is no longer queued changes nothing and says nothing', async () => {
  // The harmless race: the message has already been taken (or the queue was cleared) when the second
  // press arrives. The person's intent is satisfied, so this must resolve as a no-op - not throw, not
  // touch the queue, not bump the generation, and not stop the run that is answering.
  const agent = new FakeAgent()
  agent.runStatus = 'running'
  const kept = enqueueMessage(agent.items, { text: 'already being answered' })
  agent.items = kept.items
  const generationBefore = agent.generationCount

  const state = await sendQueuedNow(agent, 'not-in-the-queue')

  assert.equal(state.status, 'running', 'the running answer was disturbed')
  assert.equal(agent.runStatus, 'running')
  assert.deepEqual(agent.items.map((entry) => entry.request.text), ['already being answered'])
  assert.equal(agent.generationCount, generationBefore, 'the no-op began a stop')
  assert.deepEqual(agent.started, [], 'the no-op started a run')
})

test('the no-op path carries no user-facing English assertion', () => {
  const source = readFileSync(join(process.env.ASTER_REPO_ROOT ?? join(__dirname, '..'), 'src', 'agent', 'send-now.ts'), 'utf8')
  assert.doesNotMatch(source, /throw new Error\('That message is no longer queued/, 'the English assertion is back on a path that reaches the panel')
})

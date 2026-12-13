/**
 * C16 input layer: the user's message text reaches the main-process act call.
 *
 * The value is not a tool argument. The test starts at `AgentHost.prompt`, lets a fake child answer the
 * prompt and a fake browser call arrive through the same `receive` path the utility process uses, and
 * captures the options `Interaction.act` actually receives. It never assigns the host's private field
 * and never calls `Interaction.act` directly with a made-up string.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { AgentHost } from '../src/main/agent-host'
import type { AgentBrowser } from '../src/main/browser-router'
import type { Interaction } from '../src/main/interaction/session'
import type { SettingsStore } from '../src/main/settings-store'

const page = {
  isDestroyed: () => false,
  getURL: () => 'https://example.test/',
  getTitle: () => 'fixture',
  executeJavaScriptInIsolatedWorld: async () => ({}),
  debugger: {
    isAttached: () => false,
    attach: () => undefined,
    detach: () => undefined,
    sendCommand: async () => ({}),
    on: () => undefined,
    removeListener: () => undefined
  }
}

const tab = { id: 1, title: 'Fixture', url: 'https://example.test/' }
const browser = {
  currentProfileId: () => 'test-profile',
  activeTab: () => tab,
  listTabs: () => [tab],
  privateTab: () => false,
  accessibleToAgent: () => true,
  accessibleToCaller: () => true,
  ownsTab: () => true,
  webContentsOf: () => page
} as unknown as AgentBrowser

const settings = {} as SettingsStore

type PromptMessage = { type?: string; method?: string; id?: number; params?: { text?: string } }

const receive = (host: AgentHost, message: unknown): void => {
  ;(host as unknown as { receive(value: unknown): void }).receive(message)
}

const state = (status: 'idle' | 'running' | 'error' | 'starting', revision: number) => ({
  type: 'event',
  event: {
    type: 'agent',
    state: { status, revision, configured: true, providerLabel: 'test', model: 'test', messages: [] }
  }
})

const answer = {
  tabId: 1,
  ref: 'r0',
  action: 'fill',
  delivery: 'applied',
  effect: 'none',
  pendingRequests: 0,
  requestsAfter: { available: false, reason: 'test source' }
}

const captureInteraction = (captured: Array<{ userMessage?: string }>): Interaction => ({
  act: async (
    _tabId: number,
    _contents: unknown,
    _command: unknown,
    _network: unknown,
    options: { userMessage?: string } = {}
  ) => {
    captured.push(options)
    return answer
  }
}) as unknown as Interaction

const makeHost = (
  interaction: Interaction,
  respond: (host: AgentHost, message: PromptMessage) => void
): AgentHost => {
  let host: AgentHost
  const child = {
    postMessage(message: PromptMessage): void {
      queueMicrotask(() => respond(host, message))
    }
  }
  host = new AgentHost(browser, settings, () => undefined, null, interaction)
  ;(host as unknown as { child: unknown }).child = child
  return host
}

const deliverAct = (host: AgentHost, id: number, value: string): void => {
  receive(host, {
    type: 'browser',
    id,
    method: 'act',
    params: { tabId: 1, ref: 'r0', action: 'fill', value },
    owner: 'chat:test'
  })
}

test('C16 input: delivered on every one of 20 real prompt paths', async (t) => {
  let revision = 0
  const captured: Array<{ userMessage?: string }> = []
  const host = makeHost(captureInteraction(captured), (current, message) => {
    if (message.type !== 'call' || message.method !== 'prompt') return
    // The real child publishes `running` before it answers the prompt. The host deliberately refuses
    // to keep text for a turn it has not seen start.
    receive(current, state('running', ++revision))
    receive(current, {
      type: 'result',
      id: message.id,
      outcome: { ok: true, result: { accepted: true, queued: false } }
    })
  })

  for (let index = 0; index < 20; index += 1) {
    const text = `message ${index}: Hunter2 exact case`
    await host.prompt({ text })
    deliverAct(host, 100 + index, `value-${index}`)
    await new Promise<void>((resolve) => setImmediate(resolve))
    receive(host, state('idle', ++revision))
  }

  const delivered = captured.filter(
    (entry, index) => entry.userMessage === `message ${index}: Hunter2 exact case`
  ).length
  t.diagnostic(`C16-input: delivered=${delivered}/20`)
  assert.equal(delivered, 20, 'the exact message must reach act on every prompt path')
})

test('C16 input: queued text is promoted in order, stale idle cannot clear it, error clears it', async (t) => {
  let revision = 0
  const captured: Array<{ userMessage?: string }> = []
  const host = makeHost(captureInteraction(captured), (current, message) => {
    if (message.type !== 'call' || message.method !== 'prompt') return
    if (message.params?.text === 'queued B') {
      receive(current, {
        type: 'result',
        id: message.id,
        outcome: { ok: true, result: { accepted: true, queued: true } }
      })
      return
    }
    receive(current, state('running', ++revision))
    receive(current, {
      type: 'result',
      id: message.id,
      outcome: { ok: true, result: { accepted: true, queued: false } }
    })
  })

  await host.prompt({ text: 'running A' })
  await host.prompt({ text: 'queued B' })

  // A ends, then B starts. The old idle event (revision 2) is followed by a running event (3).
  receive(host, state('idle', ++revision))
  receive(host, state('running', ++revision))
  // A stale copy of A's idle event arrives after B started; it must not erase B's text.
  receive(host, state('idle', 1))
  deliverAct(host, 1, 'queued-from-B')
  await new Promise<void>((resolve) => setImmediate(resolve))

  const queuedDelivered = captured[0]?.userMessage === 'queued B' ? 1 : 0
  receive(host, state('error', ++revision))
  deliverAct(host, 2, 'after-error-2')
  await new Promise<void>((resolve) => setImmediate(resolve))
  const errorCleared = captured[1] !== undefined && captured[1].userMessage === undefined ? 1 : 0

  t.diagnostic(`C16-input: queued=${queuedDelivered} error-cleared=${errorCleared}`)
  assert.equal(queuedDelivered, 1, 'a queued prompt must supply its own turn text')
  assert.equal(errorCleared, 1, 'an error must clear the active text')
})

test('C16 input: a late idle from the previous turn cannot clear the new turn', async (t) => {
  let revision = 0
  const captured: Array<{ userMessage?: string }> = []
  const host = makeHost(captureInteraction(captured), (current, message) => {
    if (message.type !== 'call' || message.method !== 'prompt') return
    receive(current, state('running', ++revision))
    receive(current, {
      type: 'result',
      id: message.id,
      outcome: { ok: true, result: { accepted: true, queued: false } }
    })
  })

  await host.prompt({ text: 'turn A' })
  receive(host, state('idle', ++revision))
  await host.prompt({ text: 'turn B' })
  // The previous turn's idle is delivered a second time, one revision late; it must not touch B.
  receive(host, state('idle', revision - 1))
  deliverAct(host, 1, 'stale-idle-B')
  await new Promise<void>((resolve) => setImmediate(resolve))

  const survived = captured[0]?.userMessage === 'turn B' ? 1 : 0
  t.diagnostic(`C16-input: stale-idle kept=${survived}`)
  assert.equal(survived, 1, 'an idle older than the turn in flight must not clear its text')
})

test('C16 input: the agent process exiting drops the text', async (t) => {
  let revision = 0
  const captured: Array<{ userMessage?: string }> = []
  const host = makeHost(captureInteraction(captured), (current, message) => {
    if (message.type !== 'call' || message.method !== 'prompt') return
    receive(current, state('running', ++revision))
    receive(current, {
      type: 'result',
      id: message.id,
      outcome: { ok: true, result: { accepted: true, queued: false } }
    })
  })

  await host.prompt({ text: 'turn that lost its process' })
  deliverAct(host, 1, 'exit-before')
  await new Promise<void>((resolve) => setImmediate(resolve))
  const beforeExit = captured[0]?.userMessage === 'turn that lost its process' ? 1 : 0

  // Standing in for a closed app: the restart timer is the part of the exit path a test must not run.
  ;(host as unknown as { stoppedIntentionally: boolean }).stoppedIntentionally = true
  const child = (host as unknown as { child: unknown }).child
  ;(host as unknown as { childExited(child: unknown, code: number): void }).childExited(child, 1)
  deliverAct(host, 2, 'exit-after')
  await new Promise<void>((resolve) => setImmediate(resolve))
  const afterExit = captured[1] !== undefined && captured[1].userMessage === undefined ? 1 : 0

  t.diagnostic(`C16-input: before-exit=${beforeExit} after-exit-cleared=${afterExit}`)
  assert.equal(beforeExit, 1, 'the text must be there before the process exits')
  assert.equal(afterExit, 1, 'a dead process cannot have a turn in flight')
})

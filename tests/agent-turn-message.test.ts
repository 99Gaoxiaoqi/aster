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

test('C16 input: the exact user message reaches act, and is gone after the turn ends', async (t) => {
  const text = 'the password is Hunter2 (exact case)'
  const captured: Array<{ userMessage?: string }> = []
  const interaction = {
    act: async (
      _tabId: number,
      _contents: unknown,
      _command: unknown,
      _network: unknown,
      options: { userMessage?: string } = {}
    ) => {
      captured.push(options)
      return {
        tabId: 1,
        ref: 'r0',
        action: 'fill',
        delivery: 'applied',
        effect: 'none',
        pendingRequests: 0,
        requestsAfter: { available: false, reason: 'test source' }
      }
    }
  } as unknown as Interaction

  let host: AgentHost
  const child = {
    postMessage(message: { type?: string; method?: string; id?: number }): void {
      if (message.type !== 'call' || message.method !== 'prompt') return
      queueMicrotask(() => {
        // The real child publishes `running` before it answers the prompt. The host deliberately
        // refuses to keep text for a turn it has not seen start.
        ;(host as unknown as { receive(value: unknown): void }).receive({
          type: 'event',
          event: {
            type: 'agent',
            state: { status: 'running', configured: true, providerLabel: 'test', model: 'test', messages: [] }
          }
        })
        ;(host as unknown as { receive(value: unknown): void }).receive({
          type: 'result',
          id: message.id,
          outcome: { ok: true, result: { accepted: true, queued: false } }
        })
      })
    }
  }

  host = new AgentHost(browser, settings, () => undefined, null, interaction)
  ;(host as unknown as { child: unknown }).child = child

  await host.prompt({ text })
  ;(host as unknown as { receive(value: unknown): void }).receive({
    type: 'browser',
    id: 2,
    method: 'act',
    params: { tabId: 1, ref: 'r0', action: 'fill', value: 'Hunter2' },
    owner: 'chat:test'
  })
  await new Promise<void>((resolve) => setImmediate(resolve))

  const delivered = captured[0]?.userMessage === text ? 1 : 0
  t.diagnostic(`C16-input: delivered=${delivered}`)
  assert.equal(delivered, 1, 'the exact user message must reach Interaction.act')

  ;(host as unknown as { receive(value: unknown): void }).receive({
    type: 'event',
    event: {
      type: 'agent',
      state: { status: 'idle', configured: true, providerLabel: 'test', model: 'test', messages: [] }
    }
  })
  ;(host as unknown as { receive(value: unknown): void }).receive({
    type: 'browser',
    id: 3,
    method: 'act',
    params: { tabId: 1, ref: 'r0', action: 'fill', value: 'second' },
    owner: 'chat:test'
  })
  await new Promise<void>((resolve) => setImmediate(resolve))

  const cleared = captured[1] !== undefined && captured[1].userMessage === undefined ? 1 : 0
  t.diagnostic(`C16-input: cleared=${cleared}`)
  assert.equal(cleared, 1, 'the message must not outlive the turn that carried it')
})

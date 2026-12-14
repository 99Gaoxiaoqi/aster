/**
 * @kind behavior
 *
 * C23: a private tab is answered with "you cannot reach this", not with an empty page.
 *
 * `observe` on a private tab must not come back as `{ nodes: [] }`. "The page has no elements" and "this
 * page is not yours to look at" are different facts, and only the second one tells the model to stop
 * instead of scrolling. The refusal is decided once, in `runBrowserMethod`, before any interaction
 * starts; this test drives that path through the host's own message channel rather than calling the
 * guard directly, so it also covers the answer the child process actually receives.
 *
 * Injection (scripts/inject-check.mjs --only C23): in agent-host.ts, answer a private refusal on
 * `observe` with `{ ok: true, result: { nodes: [] } }` instead of the error - the model then reads
 * "this page is empty" while the tab was never looked at.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { AgentHost } from '../src/main/agent-host'
import type { AgentBrowser } from '../src/main/browser-router'
import type { Interaction } from '../src/main/interaction/session'
import type { SettingsStore } from '../src/main/settings-store'

const page = {
  isDestroyed: () => false,
  getURL: () => 'https://private.example/secret',
  getTitle: () => 'Private',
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

const privateTab = { id: 7, title: 'Private', url: 'https://private.example/secret', private: true, owner: 'user' }

const browser = {
  currentProfileId: () => 'test-profile',
  activeTab: () => null,
  listTabs: () => [privateTab],
  privateTab: (id: number) => id === 7,
  accessibleToAgent: () => true,
  accessibleToCaller: () => true,
  ownsTab: () => false,
  webContentsOf: () => page
} as unknown as AgentBrowser

type Outcome = { ok: boolean; error?: string; result?: { nodes?: unknown[] } }

const receive = (host: AgentHost, message: unknown): void => {
  ;(host as unknown as { receive(value: unknown): void }).receive(message)
}

const makeHost = (outcomes: Outcome[]): AgentHost => {
  const child = {
    postMessage(message: { type?: string; outcome?: Outcome }): void {
      if (message.type === 'browserResult' && message.outcome !== undefined) outcomes.push(message.outcome)
    }
  }
  const host = new AgentHost(
    browser,
    {} as SettingsStore,
    () => undefined,
    null,
    {} as Interaction
  )
  ;(host as unknown as { child: unknown }).child = child
  return host
}

test('C23: observe on a private tab refuses instead of answering with an empty page', async (t) => {
  const outcomes: Outcome[] = []
  const host = makeHost(outcomes)
  receive(host, { type: 'browser', id: 1, method: 'observe', params: { tabId: 7 }, owner: 'chat:test' })
  await new Promise<void>((resolve) => setImmediate(resolve))

  const outcome = outcomes[0]
  const asEmptyPage =
    outcome !== undefined && outcome.ok === true && Array.isArray(outcome.result?.nodes) ? 1 : 0
  // Printed before the assertions so a red run still carries the row inject-check reads.
  t.diagnostic(`C23-private: answers=${outcomes.length} emptyPage=${asEmptyPage}`)

  assert.equal(outcomes.length, 1, 'observe on a private tab produced no answer at all')
  assert.equal(asEmptyPage, 0, 'a private tab was answered as a page with no elements')
  assert.equal(outcome?.ok, false, 'a private tab was answered as a success')
  assert.match(String(outcome?.error ?? ''), /隐私/, 'the answer does not say the page is private')
})

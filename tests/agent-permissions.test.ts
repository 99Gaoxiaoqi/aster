/**
 * @kind behavior
 *
 * #239 agent permission surface: cross-Profile tabs, agent-tab dialog/permission arbitration and the
 * per-turn space Profile. The tests exercise the real policy modules and the AgentHost paths that
 * call them; no Electron window is required.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { AgentHost } from '../src/main/agent-host'
import { getAgentPermissionBridge, setAgentPermissionBridge } from '../src/main/agent-permission-bridge'
import type { AgentBrowser } from '../src/main/browser-router'
import { DialogLog, agentDialogAnswer, type DialogRecord } from '../src/main/interaction/dialog-log'
import type { Interaction } from '../src/main/interaction/session'
import type { SettingsStore } from '../src/main/settings-store'
import { agentSitePolicy } from '../src/main/site-permissions/agent-policy'
import { browserNoteText } from '../src/renderer/src/copy/browser-note'
import { accessFor, callerCanAccessTab } from '../src/main/tab-ownership'

type Listener = (event: unknown, method: string, params: unknown) => void

const fakeDialogTarget = () => {
  const listeners = new Set<Listener>()
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = []
  return {
    listeners,
    sent,
    target: {
      isDestroyed: () => false,
      getURL: () => 'https://example.test/',
      debugger: {
        isAttached: () => true,
        attach: () => undefined,
        detach: () => undefined,
        sendCommand: async (method: string, params?: Record<string, unknown>) => {
          sent.push(params === undefined ? { method } : { method, params })
          return {}
        },
        on: (_event: 'message', listener: Listener) => listeners.add(listener),
        removeListener: (_event: 'message', listener: Listener) => listeners.delete(listener)
      }
    }
  }
}

test('agent dialog policy acknowledges alert/beforeunload and dismisses confirm/prompt', () => {
  assert.deepEqual(agentDialogAnswer('alert'), { accept: true })
  assert.deepEqual(agentDialogAnswer('beforeunload'), { accept: true })
  assert.deepEqual(agentDialogAnswer('confirm'), { accept: false })
  assert.deepEqual(agentDialogAnswer('prompt'), { accept: false })
  assert.deepEqual(agentDialogAnswer('unknown'), { accept: false })
})

test('an agent-controlled dialog is answered through Page.handleJavaScriptDialog and recorded', async () => {
  const box = fakeDialogTarget()
  const log = new DialogLog()
  const answers: Array<{ dialog: DialogRecord; accept: boolean }> = []
  log.watch(7, box.target, {
    answer: (dialog) => agentDialogAnswer(dialog.type),
    onAnswer: (dialog, answer) => answers.push({ dialog, accept: answer.accept })
  })
  for (const listener of box.listeners) {
    listener({}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete?', url: 'https://example.test/cart' })
  }
  const handled = box.sent.filter((entry) => entry.method === 'Page.handleJavaScriptDialog')
  assert.equal(handled.length, 1)
  assert.deepEqual(handled[0]?.params, { accept: false })
  assert.equal(answers.length, 1)
  assert.equal(answers[0]?.accept, false)
  const report = await log.report(7)
  assert.equal(report.opened, 1)
  assert.equal(report.open, 1, 'still open until Chromium reports the dialog closed')
  assert.equal(report.recent[0]?.answer, 'dismissed')
  assert.equal(report.recent[0]?.answeredBy, 'agent')
})

test('without an answer policy DialogLog still never answers (C20 remains)', async () => {
  const box = fakeDialogTarget()
  const log = new DialogLog()
  log.watch(3, box.target)
  for (const listener of box.listeners) {
    listener({}, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: '', url: 'https://example.test/' })
  }
  assert.equal(box.sent.filter((entry) => entry.method === 'Page.handleJavaScriptDialog').length, 0)
  const report = await log.report(3)
  assert.equal(report.open, 1)
  assert.equal(report.recent[0]?.answer, undefined)
})

test('agent-tab site permissions honour a remembered decision and otherwise refuse without a dialog', () => {
  assert.deepEqual(agentSitePolicy(null), { allowed: false, remembered: false })
  assert.deepEqual(agentSitePolicy(false), { allowed: false, remembered: true })
  assert.deepEqual(agentSitePolicy(true), { allowed: true, remembered: true })
})

test('browser notes render in both languages without catalog changes', () => {
  const dialog = { kind: 'dialog' as const, type: 'confirm', decision: 'dismissed' as const, message: 'Delete?', url: 'https://example.test/' }
  assert.match(browserNoteText('zh-CN', dialog), /Aster 已代答页面 confirm 弹窗（已关闭）：Delete\?/)
  assert.match(browserNoteText('en', dialog), /Aster answered a page confirm dialog \(dismissed\): Delete\?/)
  const permission = { kind: 'permission' as const, origin: 'https://example.test', permission: 'media', decision: 'denied' as const, remembered: false }
  assert.match(browserNoteText('zh-CN', permission), /拒绝.*media.*不记住/)
  assert.match(browserNoteText('en', permission), /denied media.*not remembered/)
})

test('#239 cross-Profile access: user tabs readable, another agent tab not, writes stay owner-only', () => {
  const userWork = { id: 11, owner: 'user', profileId: 'work', url: 'https://work.example/' }
  const ownWork = { id: 12, owner: 'chat:A', profileId: 'work', url: 'https://own.example/' }
  const otherWork = { id: 13, owner: 'chat:B', profileId: 'work', url: 'https://other.example/' }
  assert.equal(accessFor('chat:A', userWork, null), true)
  assert.equal(accessFor('chat:A', ownWork, null), true)
  assert.equal(accessFor('chat:A', otherWork, null), false)
  assert.equal(callerCanAccessTab('chat:A', 'user', 11, null), true)
  assert.equal(callerCanAccessTab('chat:A', 'user', 11, 11, 'chat:A'), false)
})

const pageBox = {
  listeners: new Set<Listener>(),
  sent: [] as Array<{ method: string; params?: Record<string, unknown> }>
}
const page = {
  id: 501,
  isDestroyed: () => false,
  getURL: () => 'https://example.test/',
  getTitle: () => 'fixture',
  executeJavaScriptInIsolatedWorld: async () => ({}),
  debugger: {
    isAttached: () => true,
    attach: () => undefined,
    detach: () => undefined,
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      pageBox.sent.push(params === undefined ? { method } : { method, params })
      return {}
    },
    on: (_event: 'message', listener: Listener) => pageBox.listeners.add(listener),
    removeListener: (_event: 'message', listener: Listener) => pageBox.listeners.delete(listener)
  }
}

const makeHost = () => {
  let profile = 'default'
  const tabs = [
    { id: 11, title: 'User work', url: 'https://work.example/', profileId: 'work', owner: 'user' },
    { id: 12, title: 'Own work', url: 'https://own.example/', profileId: 'work', owner: 'chat:A', agent: true },
    { id: 13, title: 'Other agent', url: 'https://other.example/', profileId: 'work', owner: 'chat:B', agent: true }
  ]
  const opened: Array<{ url: string; profileId: string | undefined; owner: string | undefined }> = []
  const browser = {
    currentProfileId: () => profile,
    activeTab: () => null,
    listTabs: () => tabs,
    privateTab: () => false,
    accessibleToAgent: () => true,
    accessibleToCaller: (caller: string, id: number) => {
      const tab = tabs.find((entry) => entry.id === id)
      return tab === undefined ? false : accessFor(caller, tab, null)
    },
    ownsTab: (caller: string, id: number) => tabs.find((entry) => entry.id === id)?.owner === caller,
    agentDriven: (id: number) => tabs.find((entry) => entry.id === id)?.agent === true,
    agentTabOfContents: (contentsId: number) => (contentsId === page.id ? { id: 12, profileId: 'work' } : null),
    webContentsOf: () => page,
    openAgentTab: async (url: string, _group?: string, profileId?: string, owner?: string) => {
      opened.push({ url, profileId, owner })
      return { id: 20, title: url, url, profileId: profileId ?? 'default' }
    }
  } as unknown as AgentBrowser
  const posted: Array<Record<string, unknown>> = []
  const host = new AgentHost(browser, {} as SettingsStore, () => undefined, null, {
    observe: async () => ({ nodes: [] })
  } as unknown as Interaction)
  ;(host as unknown as { child: unknown }).child = {
    postMessage(message: Record<string, unknown>) {
      posted.push(message)
      if (message.type === 'call' && message.method === 'prompt') {
        const id = message.id as number
        const params = message.params as { text: string }
        if (params.text === 'queued B') {
          queueMicrotask(() =>
            (host as unknown as { receive(value: unknown): void }).receive({
              type: 'result',
              id,
              outcome: { ok: true, result: { accepted: true, queued: true } }
            })
          )
          return
        }
        queueMicrotask(() => {
          const receive = (host as unknown as { receive(value: unknown): void }).receive.bind(host)
          receive({
            type: 'event',
            event: { type: 'agent', state: { status: 'running', revision: 1, configured: true, providerLabel: 't', model: 'm', messages: [] } }
          })
          receive({ type: 'result', id, outcome: { ok: true, result: { accepted: true, queued: false } } })
        })
      }
      if (message.type === 'call' && message.method === 'note') {
        queueMicrotask(() =>
          (host as unknown as { receive(value: unknown): void }).receive({
            type: 'result',
            id: message.id,
            outcome: { ok: true, result: { ok: true } }
          })
        )
      }
    }
  }
  return {
    host,
    posted,
    opened,
    setProfile: (next: string) => {
      profile = next
    }
  }
}

const receive = (host: AgentHost, message: unknown): void => {
  ;(host as unknown as { receive(value: unknown): void }).receive(message)
}

test('#239 list_tabs returns user tabs across Profiles with a profile tag and hides another agent tab', async () => {
  const { host, posted } = makeHost()
  receive(host, { type: 'browser', id: 1, method: 'list_tabs', params: {}, owner: 'chat:A' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const answer = posted.find((entry) => entry.type === 'browserResult' && entry.id === 1) as
    | { outcome?: { ok?: boolean; result?: Array<{ id: number; profile?: string }> } }
    | undefined
  assert.equal(answer?.outcome?.ok, true)
  const result = answer?.outcome?.result ?? []
  assert.deepEqual(result.map((tab) => `${tab.id}:${tab.profile}`), ['11:work', '12:work'])
})

test('#239 open_tab follows the space Profile of each turn, including a queued turn', async () => {
  const { host, opened } = makeHost()
  await host.prompt({ text: 'turn A' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  receive(host, { type: 'browser', id: 10, method: 'open_tab', params: { url: 'https://a.example/' }, owner: 'chat:A' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(opened.at(-1)?.profileId, 'default')

  // A queued turn must follow the space on screen when it starts, not when it was queued.
  const host2 = makeHost()
  await host2.host.prompt({ text: 'turn A' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  await host2.host.prompt({ text: 'queued B' })
  host2.setProfile('work')
  receive(host2.host, {
    type: 'event',
    event: { type: 'agent', state: { status: 'idle', revision: 2, configured: true, providerLabel: 't', model: 'm', messages: [] } }
  })
  receive(host2.host, {
    type: 'event',
    event: { type: 'agent', state: { status: 'running', revision: 3, configured: true, providerLabel: 't', model: 'm', messages: [] } }
  })
  receive(host2.host, { type: 'browser', id: 11, method: 'open_tab', params: { url: 'https://b.example/' }, owner: 'chat:A' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(host2.opened.at(-1)?.profileId, 'work')
})

test('#239 AgentHost answers dialogs on its own tab and records the decision as a note', async () => {
  const { host, posted } = makeHost()
  receive(host, { type: 'browser', id: 20, method: 'observe', params: { tabId: 12 }, owner: 'chat:A' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  for (const listener of pageBox.listeners) {
    listener({}, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Saved', url: 'https://example.test/' })
  }
  await new Promise<void>((resolve) => setImmediate(resolve))
  const handled = pageBox.sent.filter((entry) => entry.method === 'Page.handleJavaScriptDialog')
  assert.equal(handled.length, 1)
  assert.deepEqual(handled[0]?.params, { accept: true })
  const note = posted.find((entry) => entry.type === 'call' && entry.method === 'note')
  const payload = (note?.params as { note?: { kind?: string; type?: string; decision?: string; message?: string } } | undefined)?.note
  assert.equal(payload?.kind, 'dialog')
  assert.equal(payload?.type, 'alert')
  assert.equal(payload?.decision, 'accepted')
  assert.equal(payload?.message, 'Saved')
})

test('#239 the permission bridge answers for an agent tab and records a note in the conversation', async () => {
  const { host, posted } = makeHost()
  const bridge = getAgentPermissionBridge()
  assert.ok(bridge !== null)
  assert.deepEqual(bridge?.agentTab(page.id), { id: 12, profileId: 'work' })
  assert.equal(bridge?.agentTab(999), null)
  bridge?.note({ kind: 'permission', origin: 'https://example.test', permission: 'media', decision: 'denied', remembered: false })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const note = posted.find((entry) => entry.type === 'call' && entry.method === 'note')
  assert.ok(note !== undefined)
  assert.equal((note?.params as { note?: { kind?: string } } | undefined)?.note?.kind, 'permission')
  void host
  setAgentPermissionBridge(null)
})

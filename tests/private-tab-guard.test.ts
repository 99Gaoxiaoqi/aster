/**
 * @kind behavior
 *
 * Private tabs are refused by every browser tool that can resolve one, not only by read_tab and
 * screenshot_tab. The table and the source window are both part of the test: a new tab-touching case
 * must be registered, branches must not resolve a target themselves, and the guard must run before
 * presence or activity can see the call.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import type { TabInfo } from '../src/shared/types.js'
import { codeOnly } from './support/source-window.js'
import { TOOL_TAB_ACCESS } from '../src/main/tool-tab-access.js'
import {
  AccessRefusal,
  NoTargetTabRefusal,
  PrivateTabRefusal,
  WriteRefusal,
  assertCallerAllowed,
  resolveToolTarget
} from '../src/main/tool-tab-guard.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const tab = (
  id: number,
  privateTab: boolean,
  agent = false,
  owner = 'user',
  openedBy?: string
): TabInfo & { owner: string; openedBy?: string } => ({
  id,
  title: privateTab ? 'Private title' : 'Public title',
  url: privateTab ? 'https://private.example/secret' : 'https://public.example/',
  displayUrl: privateTab ? 'private.example/secret' : 'public.example',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  agent,
  owner,
  ...(openedBy === undefined ? {} : { openedBy }),
  group: 'Workspace',
  color: '#000000',
  crashed: false,
  private: privateTab
})

const browser = (
  tabs: Array<TabInfo & { owner?: string; openedBy?: string }>,
  active: number | null,
  /** Ids that live in a private window: real, but never in `tabs`. */
  hidden: number[] = []
): {
  activeTab: () => TabInfo | null
  listTabs: () => TabInfo[]
  privateTab: (id: number) => boolean
  accessibleToCaller: (caller: string, id: number) => boolean
} => ({
  activeTab: () => tabs.find((entry) => entry.id === active) ?? null,
  listTabs: () => tabs,
  privateTab: (id) => hidden.includes(id),
  accessibleToCaller: (caller, id) => {
    if (caller.startsWith('external:')) return false
    const entry = tabs.find((candidate) => candidate.id === id)
    if (entry === undefined) return false
    const owner = entry.owner ?? 'user'
    return owner === caller || (owner === 'user' && id === active && entry.openedBy === undefined)
  }
})

test('every content-reading browser method refuses a private explicit target', () => {
  const privateTab = tab(7, true, true, 'chat:A')
  const publicTab = tab(8, false)
  const target = browser([privateTab, publicTab], publicTab.id)
  for (const [method, access] of Object.entries(TOOL_TAB_ACCESS)) {
    if (access.touchesTab === 'none' || !access.readsContent) continue
    assert.throws(
      () => resolveToolTarget(method, { tabId: privateTab.id }, target, 'chat:A'),
      (error: unknown) => error instanceof PrivateTabRefusal,
      `${method} accepted a private tab`
    )
  }
})

test('an omitted id resolves to the active private tab before the refusal', () => {
  const privateTab = tab(7, true, false, 'user')
  const target = browser([privateTab], privateTab.id)
  for (const [method, access] of Object.entries(TOOL_TAB_ACCESS)) {
    if (access.touchesTab === 'none') continue
    if (access.touchesTab === 'byArg' && access.required) continue
    assert.throws(
      () => resolveToolTarget(method, {}, target, 'chat:A'),
      (error: unknown) => error instanceof PrivateTabRefusal,
      `${method} treated "no id" as permission to use the active private tab`
    )
  }
})

test('a public target remains usable, and list/open do not resolve a tab', () => {
  const privateTab = tab(7, true, false, 'user')
  const publicTab = tab(8, false)
  const target = browser([privateTab, publicTab], publicTab.id)
  for (const [method, access] of Object.entries(TOOL_TAB_ACCESS)) {
    if (access.touchesTab === 'none') continue
    // A write tool asks a second question - "is this tab yours" - and this fake tab belongs to the
    // person, so resolving it is correctly refused. C19/C26 test that separately; here the rule under
    // test is only that an ordinary tab is addressable, so the write rows are asserted below.
    if (access.writes) continue
    assert.equal(resolveToolTarget(method, { tabId: publicTab.id }, target, 'chat:A'), publicTab.id, method)
  }
  assert.throws(
    () => resolveToolTarget('act', { tabId: publicTab.id }, target, 'chat:A'),
    (error: unknown) => error instanceof WriteRefusal
  )
  assert.equal(resolveToolTarget('list_tabs', {}, target, 'chat:A'), null)
  assert.equal(resolveToolTarget('open_tab', { url: 'https://new.example' }, target, 'chat:A'), null)
})

test('an explicit other-session tab is refused before the private check', () => {
  const userTab = tab(9, false)
  const activeTab = tab(8, false)
  const target = browser([userTab, activeTab], activeTab.id)
  assert.throws(
    () => resolveToolTarget('list_media', { tabId: userTab.id }, target, 'chat:A'),
    (error: unknown) => error instanceof AccessRefusal
  )
  assert.throws(
    () => resolveToolTarget('navigate_tab', { tabId: userTab.id }, target, 'chat:A'),
    (error: unknown) => error instanceof AccessRefusal
  )
  assert.throws(
    () => resolveToolTarget('close_tab', { tabId: userTab.id }, target, 'chat:A'),
    (error: unknown) => error instanceof AccessRefusal
  )
  assert.equal(resolveToolTarget('navigate_tab', { tabId: activeTab.id }, target, 'chat:A'), activeTab.id)
  assert.equal(resolveToolTarget('close_tab', { tabId: activeTab.id }, target, 'chat:A'), activeTab.id)
})

test('two sessions own their tabs independently, with a positive control', () => {
  const tabA = tab(21, false, true, 'chat:A')
  const tabB = tab(22, false, true, 'chat:B')
  const target = browser([tabA, tabB], null)
  assert.equal(resolveToolTarget('read_tab', { tabId: tabA.id }, target, 'chat:A'), tabA.id)
  assert.throws(
    () => resolveToolTarget('read_tab', { tabId: tabA.id }, target, 'chat:B'),
    (error: unknown) => error instanceof AccessRefusal
  )
  assert.throws(
    () => resolveToolTarget('read_tab', { tabId: tabA.id }, target, 'external:codex'),
    (error: unknown) => error instanceof AccessRefusal
  )
})

test('the refusal names no private id, title or url', () => {
  const privateTab = tab(7, true, true, 'chat:A')
  const target = browser([privateTab], privateTab.id)
  assert.throws(
    () => resolveToolTarget('list_media', {}, target, 'chat:A'),
    (error: unknown) => {
      assert.ok(error instanceof PrivateTabRefusal)
      assert.doesNotMatch(error.message, /7|Private title|private\.example/)
      return true
    }
  )
})

test('a private window id is refused as private, not reported as a missing tab', () => {
  // The id is real and the agent is told it in <active-tab id="20" />, so this is the one path where
  // "There is no tab 20." is a lie the person can see through: the page is on their screen.
  const publicTab = tab(8, false)
  const target = browser([publicTab], publicTab.id, [20])
  for (const [method, access] of Object.entries(TOOL_TAB_ACCESS)) {
    if (access.touchesTab !== 'byArg') continue
    assert.throws(
      () => resolveToolTarget(method, { tabId: 20 }, target, 'chat:A'),
      (error: unknown) => {
        assert.ok(error instanceof PrivateTabRefusal, `${method} did not refuse a private window tab`)
        assert.doesNotMatch(error.message, /20|no tab/i)
        return true
      }
    )
  }
  // Named individually because the rule above is deliberately *not* `readsContent`-gated, and the next
  // person will otherwise "align" navigate/close with the private-tab rule below:
  //   private tab in a regular window -> in reach, only reading refused
  //   private window's tab           -> out of reach, nothing may touch it
  // The control for the first row is the same browser answering `close_tab`/`navigate_tab` normally.
  const reachablePrivate = tab(9, true, true, 'chat:A')
  const inReach = browser([reachablePrivate], null)
  assert.throws(() => resolveToolTarget('close_tab', { tabId: 20 }, target, 'chat:A'), PrivateTabRefusal)
  assert.throws(
    () => resolveToolTarget('navigate_tab', { tabId: 20 }, target, 'chat:A'),
    PrivateTabRefusal
  )
  assert.equal(resolveToolTarget('close_tab', { tabId: reachablePrivate.id }, inReach, 'chat:A'), reachablePrivate.id)
  assert.equal(
    resolveToolTarget('navigate_tab', { tabId: reachablePrivate.id }, inReach, 'chat:A'),
    reachablePrivate.id
  )
  assert.throws(
    () => resolveToolTarget('read_tab', { tabId: reachablePrivate.id }, inReach, 'chat:A'),
    PrivateTabRefusal,
    'a private tab in a regular window must still refuse reading'
  )
  // The id was not reachable before the change and must not be now: the guard never hands it on.
  assert.throws(() => resolveToolTarget('read_tab', { tabId: 20 }, target, 'chat:A'), PrivateTabRefusal)
  // Control: a public tab in the same browser still resolves, or the branch above proves nothing.
  assert.equal(resolveToolTarget('read_tab', { tabId: publicTab.id }, target, 'chat:A'), publicTab.id)
})

test('no active tab refuses a tab tool, while confirm_action may keep a supplied url', () => {
  const target = browser([], null)
  assert.throws(() => resolveToolTarget('read_tab', {}, target, 'chat:A'), (error: unknown) => error instanceof NoTargetTabRefusal)
  assert.throws(
    () => resolveToolTarget('navigate_tab', {}, target, 'chat:A'),
    (error: unknown) => error instanceof NoTargetTabRefusal
  )
  assert.equal(resolveToolTarget('confirm_action', { url: 'https://public.example/pay' }, target, 'chat:A'), null)
  assert.equal(resolveToolTarget('download_video', { url: 'https://public.example/video' }, target, 'chat:A'), null)
  assert.throws(
    () => resolveToolTarget('read_tab', { url: 'https://public.example/page' }, target, 'chat:A'),
    (error: unknown) => error instanceof NoTargetTabRefusal,
    'a stray url must not make a read_tab skip the target rule'
  )
  assert.throws(
    () => resolveToolTarget('confirm_action', {}, target, 'chat:A'),
    (error: unknown) => error instanceof NoTargetTabRefusal
  )
})

test('an external caller is denied before any tab resolution', () => {
  const target = browser([], null)
  assert.throws(
    () => assertCallerAllowed('external:codex'),
    (error: unknown) => error instanceof AccessRefusal
  )
  assert.doesNotThrow(() => assertCallerAllowed('chat:A'))
})

test('the execute switch and the access table are the same set', (t) => {
  // Comments are stripped first: a commented-out `case 'x':` would otherwise count as a registered
  // tool, and a comment naming `args.tabId` would fail the `doesNotMatch` below.
  const source = codeOnly(readFileSync(path.join(ROOT, 'src/main/agent-host.ts'), 'utf8'))
  const executeAt = source.indexOf('private async executeBrowserMethod(')
  const executeEnd = source.indexOf('  private providerLabel(', executeAt)
  assert.ok(executeAt >= 0 && executeEnd > executeAt, 'executeBrowserMethod body was not found')
  const execute = source.slice(executeAt, executeEnd)
  const cases = [...execute.matchAll(/case '([^']+)':/g)].map((match) => match[1])
  const rows = Object.keys(TOOL_TAB_ACCESS)
  const both = cases.filter((name) => rows.includes(name)).length
  // Printed before the assertion so it is emitted on a red run as well; `both` is the number a
  // missing row moves, and it is the number scripts/inject-check.mjs reads.
  t.diagnostic(`C24-guard: switch=${cases.length} rows=${rows.length} both=${both}`)
  assert.deepEqual(new Set(cases), new Set(rows))
  assert.doesNotMatch(execute, /args\.tabId|getTab\(|activeId/)
})

test('the guard runs before presence and activity, and the refusal is content-free', () => {
  const source = readFileSync(path.join(ROOT, 'src/main/agent-host.ts'), 'utf8')
  const runAt = source.indexOf('private async runBrowserMethod(')
  const executeAt = source.indexOf('  private async executeBrowserMethod(', runAt)
  assert.ok(runAt >= 0 && executeAt > runAt, 'runBrowserMethod body was not found')
  const run = source.slice(runAt, executeAt)
  const resolveAt = run.indexOf('resolveToolTarget(method, args, this.browser, owner)')
  const presenceAt = run.indexOf("this.presence?.(presenceId, 'task:start')")
  const activityAt = run.indexOf("this.activity?.('start', method, params, undefined)")
  assert.ok(resolveAt >= 0 && presenceAt > resolveAt && activityAt > resolveAt, 'presence/activity ran before the guard')
  assert.match(run, /const presenceId = targetId/)
  assert.doesNotMatch(run, /tabIdOf|getTab\(|activeId/)
  assert.doesNotMatch(run, /this\.presence\?\.\(tabId/)
  assert.match(run, /this\.activity\?\.\(/)
  assert.match(run, /'private_tab_refused'/)
  assert.match(run, /'tab_not_accessible'/)
  assert.match(run, /'no_tab_target'/)
  assert.doesNotMatch(run.slice(resolveAt, presenceAt), /args\.tabId|url|title/)
})

test('the agent tool surface has no activation path', () => {
  const host = readFileSync(path.join(ROOT, 'src/main/agent-host.ts'), 'utf8')
  const executeAt = host.indexOf('private async executeBrowserMethod(')
  const executeEnd = host.indexOf('  private providerLabel(', executeAt)
  assert.ok(executeAt >= 0 && executeEnd > executeAt)
  const execute = host.slice(executeAt, executeEnd)
  const guard = readFileSync(path.join(ROOT, 'src/main/tool-tab-guard.ts'), 'utf8')
  const activation = /\b(activate|activateForOwner|setActive)\s*\(|activeId\s*=/
  assert.doesNotMatch(execute, activation)
  assert.doesNotMatch(guard, activation)
})

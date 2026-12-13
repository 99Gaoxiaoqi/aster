/**
 * The write-approval rules, exercised without Electron.
 *
 * The four that matter here are the ones that look identical when they are wrong: a missing token, an
 * expired one, one issued for another tab and one used twice all produce "the write did not happen".
 * The tests therefore assert the refusal *reason* as well as the refusal, because "nothing happened"
 * is what a broken build looks like too.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { Approvals } from '../src/main/interaction/approval'
import { TOOL_TAB_ACCESS, writesTab } from '../src/main/tool-tab-access'
import { resolveToolTarget, WriteRefusal } from '../src/main/tool-tab-guard'
import type { TabInfo } from '../src/shared/types'

const request = { tabId: 7, kind: 'click', summary: '点击「提交订单」' }

const clock = (): { now: () => number; advance: (ms: number) => void } => {
  let at = 1_000
  return { now: () => at, advance: (ms) => { at += ms } }
}

test('a token is single use: the second write is refused as used', (t) => {
  const approvals = new Approvals()
  const token = approvals.issue(request)
  assert.deepEqual(approvals.verify(token, request), { allowed: true })
  const second = approvals.verify(token, request)
  // Printed for scripts/inject-check.mjs before the assertion: the injection lets the second
  // use through, which makes that assertion throw.
  t.diagnostic(`C14-approval: second-use-allowed=${second.allowed ? 1 : 0}`)
  assert.equal(second.allowed, false)
  if (second.allowed) return
  assert.match(second.blocked.reason, /已经用过/)
})

test('a token for one tab does not authorise another tab', (t) => {
  const approvals = new Approvals()
  const token = approvals.issue({ tabId: 7, kind: 'click', summary: request.summary })
  const other = approvals.verify(token, { ...request, tabId: 8 })
  // Printed for scripts/inject-check.mjs before the assertion: the injection lets another tab
  // spend this token, which makes that assertion throw.
  t.diagnostic(`C13-approval: cross-tab-allowed=${other.allowed ? 1 : 0}`)
  assert.equal(other.allowed, false)
  if (other.allowed) return
  assert.match(other.blocked.reason, /另一个标签/)
  // And it did not consume the token: the tab it was issued for still works.
  assert.deepEqual(approvals.verify(token, request), { allowed: true })
})

test('a token for one summary does not authorise a different one', () => {
  const approvals = new Approvals()
  const token = approvals.issue(request)
  const changed = approvals.verify(token, { ...request, summary: '点击「删除全部」' })
  assert.equal(changed.allowed, false)
  if (changed.allowed) return
  assert.match(changed.blocked.reason, /与用户确认的不一致/)
})

test('an expired token is refused with the expiry reason, not the used one', () => {
  const time = clock()
  const approvals = new Approvals({ now: time.now, ttlMs: 120_000 })
  const token = approvals.issue(request)
  time.advance(120_000)
  const late = approvals.verify(token, request)
  assert.equal(late.allowed, false)
  if (late.allowed) return
  assert.match(late.blocked.reason, /已过期/)
})

test('a token nobody issued is refused even when its shape is perfect', () => {
  const approvals = new Approvals()
  const forged = {
    token: 'not-issued',
    tabId: 7,
    kinds: ['click'],
    summaryHash: approvals.issue(request).summaryHash,
    expiresAt: Date.now() + 60_000
  }
  const result = approvals.verify(forged, request)
  assert.equal(result.allowed, false)
  if (result.allowed) return
  assert.match(result.blocked.reason, /无效/)
})

test('a missing token is refused and says what was missing', () => {
  const approvals = new Approvals()
  const result = approvals.verify(undefined, request)
  assert.equal(result.allowed, false)
  if (result.allowed) return
  assert.match(result.blocked.reason, /缺少确认令牌/)
  assert.equal(result.blocked.action, 'click')
  assert.equal(result.blocked.summary, request.summary)
})




test('every tool row states whether it writes', () => {
  for (const [name, access] of Object.entries(TOOL_TAB_ACCESS)) {
    assert.equal(typeof access.writes, 'boolean', `${name} has no writes answer`)
  }
  assert.equal(writesTab(TOOL_TAB_ACCESS.list_tabs), false)
})

const tab = (id: number, owner: string): TabInfo => ({
  id,
  url: 'https://example.test/',
  title: 't',
  loading: false,
  private: false,
  owner
} as unknown as TabInfo)

const browser = (tabs: TabInfo[], active: TabInfo | null, owned: number[] | null) => ({
  activeTab: () => active,
  listTabs: () => tabs,
  privateTab: () => false,
  accessibleToCaller: (caller: string, id: number) => {
    const found = tabs.find((each) => each.id === id)
    return found !== undefined && ((found as unknown as { owner?: string }).owner === caller || active?.id === id)
  },
  ...(owned === null ? {} : { ownsTab: (caller: string, id: number) => owned.includes(id) })
})

test('a write row refuses the user tab that reading may use', () => {
  // C19/C26 in one place: accessibility admits the active tab, ownership does not, and a write row
  // must follow ownership. Deleting the `writes` branch turns this test green for the wrong reason.
  const userTab = tab(3, 'user')
  const writeRow = { act: { touchesTab: 'byArg', required: true, readsContent: false, urlOnly: false, writes: true } }
  const saved = TOOL_TAB_ACCESS.act
  ;(TOOL_TAB_ACCESS as unknown as Record<string, unknown>).act = writeRow.act
  try {
    const target = browser([userTab], userTab, [])
    assert.throws(
      () => resolveToolTarget('act', { tabId: 3 }, target, 'chat:A'),
      (error: unknown) => error instanceof WriteRefusal
    )
  } finally {
    if (saved === undefined) delete (TOOL_TAB_ACCESS as unknown as Record<string, unknown>).act
    else (TOOL_TAB_ACCESS as unknown as Record<string, unknown>).act = saved
  }
})

test('an owned tab is allowed to be written, and a missing ownsTab refuses', () => {
  const mine = tab(4, 'chat:A')
  const saved = TOOL_TAB_ACCESS.act
  ;(TOOL_TAB_ACCESS as unknown as Record<string, unknown>).act = {
    touchesTab: 'byArg', required: true, readsContent: false, urlOnly: false, writes: true
  }
  try {
    assert.equal(resolveToolTarget('act', { tabId: 4 }, browser([mine], null, [4]), 'chat:A'), 4)
    assert.throws(
      () => resolveToolTarget('act', { tabId: 4 }, browser([mine], null, null), 'chat:A'),
      (error: unknown) => error instanceof WriteRefusal
    )
  } finally {
    if (saved === undefined) delete (TOOL_TAB_ACCESS as unknown as Record<string, unknown>).act
    else (TOOL_TAB_ACCESS as unknown as Record<string, unknown>).act = saved
  }
})

test('C17b: a refused attempt does not consume the repeat window', () => {
  // The window counts what happened, not what was asked for. A write refused for a missing approval
  // never happened, so the person's retry - after they approved the card - must go through.
  const approvals = new Approvals()
  const action = { tabId: 7, ref: 'e12', action: 'click' }
  assert.deepEqual(approvals.check(action), { allowed: true })
  assert.equal(approvals.verify(undefined, request).allowed, false)
  // No commit, because nothing was dispatched.
  assert.deepEqual(approvals.check(action), { allowed: true })
  const token = approvals.issue(request)
  assert.deepEqual(approvals.verify(token, request), { allowed: true })
  approvals.commit(action)
  assert.equal(approvals.check(action).allowed, false)
})
test('a dispatched action is refused when repeated inside the window', (t) => {
  const time = clock()
  const approvals = new Approvals({ now: time.now, throttleMs: 5_000 })
  const action = { tabId: 7, ref: 'e12', action: 'click' }
  assert.deepEqual(approvals.check(action), { allowed: true })
  approvals.commit(action)
  time.advance(1_000)
  assert.equal(approvals.check(action).allowed, false)
  time.advance(4_000)
  const afterWindow = approvals.check(action)
  // Printed for scripts/inject-check.mjs before the assertion: 1 while the window has expired and the
  // repeat is allowed again; 0 when the injection stretches the window so it never expires.
  t.diagnostic(`C17-approval: allowed-after-window=${afterWindow.allowed ? 1 : 0}`)
  assert.deepEqual(afterWindow, { allowed: true })
})
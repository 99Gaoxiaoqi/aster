/**
 * @kind behavior
 *
 * C19: the write rule asks who owns the tab, not how far the caller can reach.
 *
 * `accessibleToCaller` admits the person's active tab, and it must keep doing so: `observe`, `read_tab`
 * and `expect` are supposed to read the page the person is looking at. The write branch is the one place
 * where that answer is the wrong question - a click lands on the person's tab, not the agent's.
 *
 * So this test builds the shape where the two answers part (reachable, not owned) and pins *which*
 * refusal comes back, not merely that one does: `WriteRefusal`. The broader `AccessRefusal` means "not in
 * your scope, go and list your tabs", which is the wrong instruction for a tab the person handed you.
 *
 * The row is written inside this test on purpose. C26 covers the real row; if this test also read the real
 * row, deleting `writes: true` there would redden both tests and the two checks would stop being two. Here
 * the row says `writes: true` no matter what the table says, so the only edit that can redden this test is
 * a change to the guard's own decision.
 * Injection (scripts/inject-check.mjs --only C19): in `src/main/tool-tab-guard.ts`, ask
 * `accessibleToCaller` where the write branch asks `ownsTab` - the readable tab then resolves and
 * `writeRefusals` goes 1 -> 0.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { TabInfo } from '../src/shared/types.js'
import { TOOL_TAB_ACCESS, type ToolTabAccess } from '../src/main/tool-tab-access.js'
import { resolveToolTarget } from '../src/main/tool-tab-guard.js'

const tab = (id: number, owner: string): TabInfo & { owner: string } => ({
  id,
  title: 'Tab',
  url: 'https://public.example/',
  displayUrl: 'public.example',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  agent: owner !== 'user',
  owner,
  group: 'Workspace',
  color: '#000000',
  crashed: false,
  private: false
})

const browser = (tabs: Array<TabInfo & { owner: string }>, active: number | null) => ({
  activeTab: () => tabs.find((entry) => entry.id === active) ?? null,
  listTabs: () => tabs,
  privateTab: () => false,
  accessibleToCaller: (caller: string, id: number) => {
    const entry = tabs.find((candidate) => candidate.id === id)
    if (entry === undefined) return false
    return entry.owner === caller || (entry.owner === 'user' && id === active)
  },
  ownsTab: (caller: string, id: number) => tabs.find((entry) => entry.id === id)?.owner === caller
})

/** How the call ended, in the three shapes that matter here. */
const outcome = (call: () => number | null): 'resolved' | 'write' | 'access' => {
  try {
    call()
    return 'resolved'
  } catch (error) {
    const kind = (error as { constructor?: { name?: string } }).constructor?.name
    return kind === 'WriteRefusal' ? 'write' : kind === 'AccessRefusal' ? 'access' : 'access'
  }
}

test('C19: a tab the caller may read is still refused for writing', (t) => {
  const saved = TOOL_TAB_ACCESS.act
  const writeRow: ToolTabAccess = { touchesTab: 'byArg', required: true, readsContent: true, urlOnly: false, writes: true }
  ;(TOOL_TAB_ACCESS as unknown as Record<string, ToolTabAccess>).act = writeRow
  try {
    const personTab = tab(5, 'user')
    const ownTab = tab(6, 'chat:A')
    const target = browser([personTab, ownTab], personTab.id)

    const onReadable = outcome(() => resolveToolTarget('act', { tabId: personTab.id }, target, 'chat:A'))
    const onOwn = outcome(() => resolveToolTarget('act', { tabId: ownTab.id }, target, 'chat:A'))
    t.diagnostic(
      `C19-own: writeRefusals=${onReadable === 'write' ? 1 : 0} accessRefusals=${onReadable === 'access' ? 1 : 0} ` +
        `owned=${onOwn === 'resolved' ? 1 : 0}`
    )

    // The control first: an owned tab must resolve, or "refused" below could be a refusal about the
    // table, the tool name, or the fake rather than about who owns the tab.
    assert.equal(onOwn, 'resolved', 'an owned tab was refused for writing, so the refusal below proves nothing')
    assert.equal(
      onReadable,
      'write',
      'a readable-but-not-owned tab got the scope refusal instead of the write refusal - the rule asked reach, not ownership'
    )
  } finally {
    ;(TOOL_TAB_ACCESS as unknown as Record<string, ToolTabAccess>).act = saved
  }
})

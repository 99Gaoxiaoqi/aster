/**
 * @kind behavior
 *
 * C26: `act` writes, and the table says so.
 *
 * The person's active tab is readable by the agent - `accessibleToCaller` admits it, and that is right
 * for `observe`, `read_tab` and `expect`. The entire difference between "read the page I am on" and
 * "click on the page I am on" is the `writes: true` on act's row in `TOOL_TAB_ACCESS`, plus the branch in
 * `resolveToolTarget` that asks the ownership question when the row says it writes.
 *
 * This test reads the **real row** rather than a copy written inside the test. A copy proves the guard,
 * not the table: deleting `writes: true` from `src/main/tool-tab-access.ts` would leave a synthetic row
 * untouched, and the assertions here would stay green while `act` clicked on the person's tab. The
 * checklist's own words for C26 are "把 act 行里的 `writes:true` 删掉 ⇒ 它退化成 `byArg,required:false`".
 *
 * The refusal is asserted as "no id came back", not as a particular error class. Pinning the class here
 * would make this test red for the wrong edit as well: C19 loosens the guard's decision (it asks reach
 * instead of ownership) and that shows up as `AccessRefusal` on the same call. Which refusal it is
 * belongs to C19; that one may write is C26's question.
 * Injection (scripts/inject-check.mjs --only C26): write `writes: false` on act's row in
 * `src/main/tool-tab-access.ts` - deleting the key is a type error, so the surviving edit is the lie.
 * The guard then resolves act to the person's active tab and `dispatched` goes 0 -> 1.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { TabInfo } from '../src/shared/types.js'
import { TOOL_TAB_ACCESS } from '../src/main/tool-tab-access.js'
import { resolveToolTarget } from '../src/main/tool-tab-guard.js'

const tab = (id: number, owner: string): TabInfo & { owner: string } => ({
  id,
  title: 'Person tab',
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

/**
 * The two answers the real browser gives, copied from `BrowserManager`:
 *   accessibleToCaller - the caller's own tabs, plus the person's active tab (`accessFor`)
 *   ownsTab            - `this.tabs.get(id)?.owner === caller`
 */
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

/** 1 when the call came back with an id (it dispatched), 0 when it refused. */
const dispatched = (call: () => number | null): number => {
  try {
    call()
    return 1
  } catch {
    return 0
  }
}

test('C26: the real act row refuses the person`s active tab', (t) => {
  const personTab = tab(3, 'user')
  const target = browser([personTab], personTab.id)

  // Both numbers come from the real table row and the real guard: `declared` is the dimension this
  // criterion is about, `dispatched` is what leaving it out would do. Printed before the assertions, so
  // the row is emitted on a red run too - inject-check reads this line.
  const readable = resolveToolTarget('read_tab', { tabId: personTab.id }, target, 'chat:A')
  const writes = dispatched(() => resolveToolTarget('act', { tabId: personTab.id }, target, 'chat:A'))
  t.diagnostic(
    `C26-writes: declared=${TOOL_TAB_ACCESS.act.writes === true ? 1 : 0} dispatched=${writes} ` +
      `readable=${readable === personTab.id ? 1 : 0}`
  )

  // The control: the very same call without the write dimension is allowed, and the same tab is
  // readable. Without it, a refusal could be about the tab rather than about writing to it.
  assert.equal(readable, personTab.id, 'read_tab lost the person`s active tab, so the refusal below is not about writing')
  assert.equal(TOOL_TAB_ACCESS.act.writes, true, 'act`s row no longer declares that it writes')
  assert.equal(writes, 0, 'act dispatched on the person`s active tab')
})

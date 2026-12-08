/**
 * @kind regression
 *
 * The rules behind three UX repairs, as arithmetic rather than as an impression:
 *
 *   1. the palette's words and the manager's behaviour name the same direction;
 *   2. an action that cannot fire on the page in front is not offered;
 *   3. an action that always asks permission is drawn as high risk.
 *
 * Each of these had a working-looking surface. The labels were backwards in two places at once
 * (the tab row derived its button from `takeOverTab`, the action table spelled the opposite), the
 * palette listed "hand back" for tabs the agent never opened, and an upload card asked every time
 * without saying why because `destructive` covered only pay and delete.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ACTIONS, actionById } from '../src/shared/actions.js'
import {
  EMPTY_MENU_CONTEXT,
  actionsAvailableIn,
  actionEnabled,
  menuItemsFor,
  type MenuContext
} from '../src/shared/context-menu.js'
import { HIGH_RISK_ACTIONS, REMEMBERABLE_ACTIONS } from '../src/shared/types.js'

const context = (over: Partial<MenuContext> = {}): MenuContext => ({
  ...EMPTY_MENU_CONTEXT,
  hasTab: true,
  ...over
})

const ids = (list: readonly { id: string }[]): string[] => list.map((row) => row.id)

test('take over means the user takes the page, and its label says so', () => {
  const takeOver = actionById('tabs:takeOver')
  const handBack = actionById('tabs:handBack')
  assert.ok(takeOver && handBack)
  // `takeOverTab()` sets agent=false: the page becomes the user's. A label claiming it hands the
  // page to the agent is the one mistake a person cannot detect until the page changes under them.
  assert.match(takeOver.label.zh, /接管/)
  assert.doesNotMatch(takeOver.label.zh, /交由.*Agent|交给.*Agent/)
  assert.match(handBack.label.zh, /Agent/)
  assert.doesNotMatch(handBack.label.zh, /交还给用户|还给你/)
  // The English rows have to say the same thing: a label that reverses the action is undetectable until
  // the page changes under the person, and that is true in either language.
  assert.match(takeOver.label.en, /[Tt]ake over/)
  assert.match(handBack.label.en, /Agent/)
})

test('the takeover pair follows ownership, not the tab existing', () => {
  const agentTab = context({ ownership: 'agent', originAgent: true })
  assert.equal(actionEnabled('tabs:takeOver', agentTab), true, 'an agent tab can be taken over')
  assert.equal(actionEnabled('tabs:handBack', agentTab), false, 'an agent tab is not handed back')

  const mine = context({ ownership: 'user', originAgent: true })
  assert.equal(actionEnabled('tabs:takeOver', mine), false, 'a page already mine cannot be taken over')
  assert.equal(actionEnabled('tabs:handBack', mine), true, 'a page the agent opened can be handed back')

  const plain = context({ ownership: 'user', originAgent: false })
  assert.equal(actionEnabled('tabs:handBack', plain), false, 'a tab the user opened has nobody to hand to')
})

test('pin and unpin are alternatives, never a pair of rows that both apply', () => {
  const pinned = context({ pinned: true })
  const unpinned = context({ pinned: false })
  assert.equal(actionEnabled('tabs:pin', pinned), false)
  assert.equal(actionEnabled('tabs:unpin', pinned), true)
  assert.equal(actionEnabled('tabs:pin', unpinned), true)
  assert.equal(actionEnabled('tabs:unpin', unpinned), false)
})

test('with no tab, nothing that needs a page is offered', () => {
  const none = EMPTY_MENU_CONTEXT
  for (const id of [
    'tabs:close',
    'tabs:reload',
    'tabs:back',
    'tabs:takeOver',
    'tabs:handBack',
    'page:print',
    'page:viewSource',
    'page:devTools',
    'page:reader',
    'page:translatePage',
    'bookmarks:add',
    'find:open',
    'zoom:in',
    'zoom:out',
    'zoom:reset',
    'tabs:split'
  ] as const) {
    assert.equal(actionEnabled(id, none), false, `${id} cannot run with no tab`)
  }
  // And the ones that are about the app, not a page, survive.
  for (const id of ['tabs:create', 'palette:open', 'settings:open', 'history:open', 'downloads:open', 'tabs:reopen'] as const) {
    assert.equal(actionEnabled(id, none), true, `${id} does not need a tab`)
  }
})

test('the palette drops actions that the context menu would grey out', () => {
  const plain = context({ ownership: 'user', originAgent: false, pinned: false })
  const available = ids(actionsAvailableIn(ACTIONS, plain))
  assert.equal(available.includes('tabs:handBack'), false)
  assert.equal(available.includes('tabs:takeOver'), false)
  assert.equal(available.includes('tabs:unpin'), false)
  assert.equal(available.includes('tabs:close'), true)
  // Stop is only meaningful while something is loading; the same list serves the menu and the palette.
  assert.equal(available.includes('tabs:stop'), false)
  assert.equal(ids(actionsAvailableIn(ACTIONS, context({ loading: true }))).includes('tabs:stop'), true)
})

test('the tab menu and the palette agree about the same tab', () => {
  const agentTab = context({ ownership: 'agent', originAgent: true })
  // The menu keeps a row and greys it; the palette drops it. Compare what can fire, which is the
  // question both surfaces answer.
  const menu: readonly string[] = menuItemsFor('tab', agentTab).flatMap((item) =>
    item.kind === 'action' && item.enabled ? [item.id] : []
  )
  const palette = ids(actionsAvailableIn(ACTIONS.filter((action) => action.scope !== 'group'), agentTab))
  for (const id of ['tabs:takeOver', 'tabs:handBack', 'tabs:pin', 'tabs:unpin', 'tabs:close']) {
    assert.equal(menu.includes(id), palette.includes(id), `${id}: two surfaces answered differently`)
  }
})

test('every always-ask action is drawn as high risk', () => {
  // Remembering a per-origin yes is only offered for the three low-risk actions; everything else
  // must carry the "asks every time" explanation, or the card asks without saying why.
  assert.deepEqual([...HIGH_RISK_ACTIONS].sort(), ['delete', 'pay', 'upload'])
  for (const action of HIGH_RISK_ACTIONS) {
    assert.equal(REMEMBERABLE_ACTIONS.includes(action), false, `${action} cannot be both remembered and always asked`)
  }
})

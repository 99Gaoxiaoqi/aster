import assert from 'node:assert/strict'
import test from 'node:test'

import { ACTIONS, actionById } from '../src/shared/actions.js'
import {
  EMPTY_MENU_CONTEXT,
  type MenuContext,
  menuActionIds,
  menuItemsFor
} from '../src/shared/context-menu.js'
import { attachContextMenu, contextFor, menuKindFor, templateFor } from '../src/main/context-menu.js'

/**
 * @kind regression
 * Landed green; its reds so far come from the checks themselves, not from a real tree defect.
 *
 * The right-click menus are four surfaces over one table. The ways they can lie, one test each:
 * a row whose id is not in `ACTIONS`, a row that disappears instead of greying out (the user aims
 * at a position, not at a label), a label copied from the table instead of read from it, and a
 * hand-back offered on a tab that never came from the agent.
 */

const tabContext = (overrides: Partial<MenuContext> = {}): MenuContext => ({
  ...EMPTY_MENU_CONTEXT,
  hasTab: true,
  ...overrides
})

const rowFor = (items: readonly ReturnType<typeof menuItemsFor>[number][], id: string) =>
  items.find((item) => item.kind === 'action' && item.id === id)

test('every action-shaped row resolves in the action table', () => {
  const contexts: MenuContext[] = [
    EMPTY_MENU_CONTEXT,
    tabContext(),
    tabContext({ ownership: 'agent' }),
    tabContext({ canGoBack: true })
  ]
  const unknown: string[] = []
  for (const kind of ['tab', 'page', 'link', 'selection'] as const) {
    for (const context of contexts) {
      for (const id of menuActionIds(menuItemsFor(kind, context))) {
        if (actionById(id) === undefined) unknown.push(`${kind}: ${id}`)
      }
    }
  }
  assert.deepEqual(unknown, [], `menu rows with no action behind them: ${unknown.join(', ')}`)
})

test('the four menus are not the same menu', () => {
  const rows = (kind: 'tab' | 'page' | 'link' | 'selection'): string[] =>
    menuItemsFor(kind, tabContext({ linkUrl: 'https://example.test/' })).map(
      // Labels are bilingual rows now; the Chinese side is the one this file has always asserted on.
      (item) => item.kind + ':' + item.label.zh
    )

  const tab = rows('tab')
  const page = rows('page')
  const link = rows('link')
  const selection = rows('selection')

  assert.ok(tab.length > 0 && page.length > 0 && link.length > 0 && selection.length > 0, 'a menu came back empty')
  assert.notDeepEqual(tab, page, 'tab and page menus are identical')
  assert.ok(link.some((row) => row.includes('链接')), 'the link menu does not offer the link address')
  // Was: no app actions in the selection menu, because nothing could run them. Translation can -
  // main handles it locally before forwarding - so the rule is now the narrower true one: an action
  // row in this menu has to be one main answers itself, not one that needs a renderer branch that
  // does not exist for a selection it cannot see.
  // `rows` builds `kind:label`, so the check is on the label the person reads.
  const offered = selection.filter((row) => row.startsWith('action:')).map((row) => row.slice('action:'.length))
  assert.deepEqual(offered, ['翻译选中文字'], `the selection menu offers ${offered.join(', ')}`)
})

test('a row that cannot fire is disabled, not dropped', () => {
  const back = rowFor(menuItemsFor('page', tabContext({ canGoBack: false })), 'tabs:back')
  assert.ok(back !== undefined, 'Back vanished instead of greying out')
  assert.equal(back.kind === 'action' && back.enabled, false, 'Back is enabled on a tab that cannot go back')
})

test('ownership follows what the main process does, not what the labels say', () => {
  // takeOverTab() sets agent=false: it turns an agent tab into the user's tab.
  const agentTab = menuItemsFor('tab', tabContext({ ownership: 'agent' }))
  const takeOver = rowFor(agentTab, 'tabs:takeOver')
  const handBackOnAgent = rowFor(agentTab, 'tabs:handBack')
  assert.equal(takeOver?.kind === 'action' && takeOver.enabled, true, 'an agent tab cannot be taken over')
  assert.equal(handBackOnAgent?.kind === 'action' && handBackOnAgent.enabled, false, 'an agent tab offers hand back')

  // A tab the user opened themselves has nobody to hand it back to.
  const ownTab = rowFor(menuItemsFor('tab', tabContext({ ownership: 'user', originAgent: false })), 'tabs:handBack')
  assert.equal(ownTab?.kind === 'action' && ownTab.enabled, false, 'a user tab with no agent origin offers hand back')

  // A tab taken over from the agent can be given back.
  const takenOver = rowFor(menuItemsFor('tab', tabContext({ ownership: 'user', originAgent: true })), 'tabs:handBack')
  assert.equal(takenOver?.kind === 'action' && takenOver.enabled, true, 'a taken-over tab cannot be handed back')
})

test('switching to the tab you already see is greys out, closing still works', () => {
  const active = menuItemsFor('tab', tabContext({ isActive: true }))
  const activate = rowFor(active, 'tabs:activate')
  const close = rowFor(active, 'tabs:close')
  assert.equal(activate?.kind === 'action' && activate.enabled, false, 'activate is offered on the active tab')
  assert.equal(close?.kind === 'action' && close.enabled, true, 'close is disabled on the active tab')

  const other = rowFor(menuItemsFor('tab', tabContext({ isActive: false })), 'tabs:activate')
  assert.equal(other?.kind === 'action' && other.enabled, true, 'activate is disabled on a background tab')
})

test('a menu without a tab disables every tab action', () => {
  const items = menuItemsFor('page', EMPTY_MENU_CONTEXT)
  const tabRows = items.filter((item) => item.kind === 'action' && item.id.startsWith('tabs:'))
  assert.ok(tabRows.length > 0, 'the page menu has no tab rows to check')
  for (const row of tabRows) {
    assert.equal(row.kind === 'action' && row.enabled, false, `${row.kind === 'action' ? row.id : '?'} is enabled with no tab`)
  }
})

test('link beats selection beats page, and the context carries the target', () => {
  assert.equal(menuKindFor({ linkURL: 'https://a.test/', selectionText: 'text' }), 'link')
  assert.equal(menuKindFor({ selectionText: '  ' }), 'page')
  assert.equal(menuKindFor({ selectionText: 'text' }), 'selection')

  const context = contextFor({ linkURL: 'https://a.test/x' }, { hasTab: true })
  assert.equal(context.linkUrl, 'https://a.test/x')
  assert.equal(context.hasTab, true, 'the caller-supplied context was lost')
})

test('the template runs the row it was built for, and copies the link it was built for', () => {
  const ran: string[] = []
  const copied: string[] = []

  const pageTemplate = templateFor(menuItemsFor('page', tabContext({ canGoBack: true })), {
    language: 'zh-CN',
    run: (id) => ran.push(id),
    writeText: (text) => copied.push(text)
  })
  const back = pageTemplate.find((row) => row.label === '后退')
  assert.ok(back !== undefined, 'the page menu has no Back row')
  back.click?.()
  assert.deepEqual(ran, ['tabs:back'], 'the Back row ran something else')

  const linkTemplate = templateFor(menuItemsFor('link', tabContext({ linkUrl: 'https://a.test/x' })), {
    language: 'zh-CN',
    run: (id) => ran.push(id),
    writeText: (text) => copied.push(text)
  })
  const copyLink = linkTemplate.find((row) => row.label === '复制链接地址')
  assert.ok(copyLink !== undefined, 'the link row is missing')
  copyLink.click?.()
  assert.deepEqual(copied, ['https://a.test/x'], 'the link row copied something else')
  assert.equal(linkTemplate.filter((row) => row.type === 'separator').length, 1, 'the link menu should have one group boundary')
})

test('a disabled row is passed through as disabled, not silently enabled', () => {
  const template = templateFor(menuItemsFor('page', tabContext({ canGoBack: false })), {
    language: 'zh-CN',
    run: () => undefined,
    writeText: () => undefined
  })
  const back = template.find((row) => row.label === '后退')
  assert.ok(back !== undefined, 'the disabled Back row was dropped')
  assert.equal(back.enabled, false, 'a row that cannot fire was handed to Electron as enabled')
})

test('the table stays the single source: menu labels are the table labels', () => {
  const mismatched: string[] = []
  for (const kind of ['tab', 'page'] as const) {
    for (const item of menuItemsFor(kind, tabContext())) {
      if (item.kind !== 'action') continue
      const action = actionById(item.id)
      if (action === undefined) continue
      if (action.label !== item.label) mismatched.push(`${item.id}: menu "${item.label}" vs table "${action.label}"`)
    }
  }
  assert.deepEqual(mismatched, [], `labels copied instead of read:\n  ${mismatched.join('\n  ')}`)
  assert.ok(ACTIONS.length > 0)
})

test('attachContextMenu pops once with the rows for the kind, and detaches cleanly', () => {
  type Listener = (event: unknown, params: { linkURL?: string; selectionText?: string }) => void
  const listeners: Listener[] = []
  const host = {
    on: (event: 'context-menu', listener: Listener) => {
      assert.equal(event, 'context-menu')
      listeners.push(listener)
      return host
    },
    removeListener: (_event: 'context-menu', listener: Listener) => {
      const index = listeners.indexOf(listener)
      if (index >= 0) listeners.splice(index, 1)
      return host
    }
  }

  const popped: Array<readonly { label?: string }[]> = []
  const runtime = {
    buildFromTemplate: (template: readonly { label?: string }[]) => ({
      popup: () => {
        popped.push(template)
      }
    })
  }

  const detach = attachContextMenu(host, {
    language: () => 'zh-CN',
    runtime,
    run: () => undefined,
    writeText: () => undefined,
    context: { hasTab: true, canGoBack: true }
  })

  assert.equal(listeners.length, 1, 'the host was not subscribed')
  listeners[0]?.({}, { selectionText: 'picked text' })
  assert.equal(popped.length, 1, 'the selection menu did not open')
  const labels = popped[0]?.map((row) => row.label) ?? []
  // The selection menu gained one action row: translation, which main answers itself (it reads the
  // selection from the page and opens the result as a tab). A separator is not a row here - it
  // contributes `undefined`, which is why the expectation has a gap rather than an empty string.
  assert.deepEqual(labels, ['复制', '全选', undefined, '翻译选中文字'], 'selection menu rows: ' + labels.map(String).join(', '))

  detach()
  assert.equal(listeners.length, 0, 'detach left the listener behind')
})
test('a context function is asked again on every popup, so a navigated tab is judged fresh', () => {
  type Listener = (event: unknown, params: { selectionText?: string }) => void
  const listeners: Listener[] = []
  const host = {
    on: (_event: 'context-menu', listener: Listener) => {
      listeners.push(listener)
      return host
    }
  }

  const popped: Array<readonly { label?: string; enabled?: boolean }[]> = []
  const runtime = {
    buildFromTemplate: (template: readonly { label?: string; enabled?: boolean }[]) => ({
      popup: () => {
        popped.push(template)
      }
    })
  }

  let canGoBack = false
  attachContextMenu(host, {
    language: () => 'zh-CN',
    runtime,
    run: () => undefined,
    writeText: () => undefined,
    // The values move between popups; a captured snapshot would report the first answer twice.
    context: () => ({ hasTab: true, canGoBack })
  })

  listeners[0]?.({}, {})
  canGoBack = true
  listeners[0]?.({}, {})

  const backState = (index: number): boolean | undefined =>
    popped[index]?.find((row) => row.label === '后退')?.enabled

  assert.equal(backState(0), false, 'Back was enabled before the tab could go back')
  assert.equal(backState(1), true, 'the second popup reused the context from the first')
})
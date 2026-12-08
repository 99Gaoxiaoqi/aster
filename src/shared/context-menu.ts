import { type ActionId, type AppAction, type Bilingual, actionById } from './actions'

/**
 * Which action belongs in which context menu, and when it can fire.
 *
 * The four menus do not carry their own labels. Every label is read from `actions.ts` and every row
 * is an `ActionId` that `actionById` can resolve, so "the menu offers it" and "the app can do it"
 * cannot drift apart. Rows that are not app actions are marked instead of smuggled in as fake ids:
 *
 *   'role'      an Electron menu role (copy, select all) - the OS already implements it
 *   'clipboard' a string handed to the OS clipboard - one line, not an app capability
 *
 * Lives in shared because both sides draw menus: the main process owns the page, link and selection
 * menus (they belong to a WebContentsView), the renderer owns the tab menu (the tab strip is app
 * chrome, and a native popup would open on the wrong window).
 */

export type MenuKind = 'tab' | 'page' | 'link' | 'selection' | 'group'

/** Who the tab currently belongs to. `agent`/`user` mirrors `TabInfo.agent`. */
export type Ownership = 'agent' | 'user'

export interface MenuContext {
  /** False when the menu was opened where no tab exists; every tab action greys out. */
  readonly hasTab: boolean
  /** True when this is the tab already on screen, which makes "switch to it" a no-op. */
  readonly isActive: boolean
  /** Current owner, not origin: a tab the user took over from the agent is 'user' here. */
  readonly ownership: Ownership
  /**
   * Whether the agent opened this tab at some point (`TabInfo.agentOwned`). Hand back is only
   * meaningful for a tab that came from the agent - a tab the user opened has nobody to hand to.
   */
  readonly originAgent: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly loading: boolean
  /** Whether the tab is pinned to the sidebar's fixed strip. */
  readonly pinned: boolean
  readonly linkUrl: string
  readonly selectionText: string
}

export const EMPTY_MENU_CONTEXT: MenuContext = {
  hasTab: false,
  isActive: false,
  ownership: 'user',
  originAgent: false,
  canGoBack: false,
  canGoForward: false,
  loading: false,
  pinned: false,
  linkUrl: '',
  selectionText: ''
}

export type MenuRole = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'

export type MenuItem =
  | {
      readonly kind: 'action'
      readonly id: ActionId
      readonly label: Bilingual
      readonly accelerator: string | null
      readonly enabled: boolean
      /** Message key explaining a disabled row, null when the action can fire. */
      readonly reason: MenuReasonKey | null
      readonly separated: boolean
    }
  | {
      readonly kind: 'role'
      readonly role: MenuRole
      readonly label: Bilingual
      readonly enabled: boolean
      readonly separated: boolean
    }
  | {
      readonly kind: 'clipboard'
      readonly label: Bilingual
      readonly text: string
      readonly separated: boolean
    }
  /**
   * A row that acts on the link the menu was opened on, rather than on the tab.
   *
   * It is not an app action: an action id is reachable from the palette and the keyboard, and this one
   * only exists where a link's address does. Advertising it as an action would put a row in the palette
   * that has nothing to open.
   */
  | {
      readonly kind: 'quickLook'
      readonly label: Bilingual
      readonly separated: boolean
    }

type LayoutEntry =
  | ActionId
  | { readonly role: MenuRole; readonly label: Bilingual }
  | { readonly clipboard: string; readonly label: Bilingual }
  | { readonly quickLook: string; readonly label: Bilingual }

const ROLE_LABELS: Record<MenuRole, Bilingual> = {
  undo: { zh: '撤销', en: 'Undo' },
  redo: { zh: '重做', en: 'Redo' },
  cut: { zh: '剪切', en: 'Cut' },
  copy: { zh: '复制', en: 'Copy' },
  paste: { zh: '粘贴', en: 'Paste' },
  selectAll: { zh: '全选', en: 'Select all' }
}

const role = (name: MenuRole): LayoutEntry => ({ role: name, label: ROLE_LABELS[name] })
const copyText = (label: Bilingual): LayoutEntry => ({ clipboard: `link`, label })
const openLink = (label: Bilingual): LayoutEntry => ({ quickLook: `link`, label })

/** Row order, grouped by separators. Written out so "generated" never means "arbitrary order". */
const LAYOUT: Record<MenuKind, readonly LayoutEntry[][]> = {
  tab: [
    ['tabs:activate'],
    ['tabs:pin', 'tabs:unpin', 'tabs:moveToGroup'],
    ['tabs:close', 'tabs:closeOthers', 'tabs:reopen', 'tabs:toggleMute'],
    ['tabs:takeOver', 'tabs:handBack']
  ],
  group: [['groups:rename', 'groups:recolor', 'groups:dissolve']],
  page: [
    [role('copy'), role('selectAll')],
    ['tabs:back', 'tabs:forward', 'tabs:reload', 'tabs:stop'],
    ['page:reader', 'page:translatePage'],
    ['page:print', 'page:viewSource', 'page:devTools'],
    ['history:open', 'settings:open']
  ],
  link: [
    [
      openLink({ zh: '在速览中打开', en: 'Open in Quick Look' }),
      copyText({ zh: '复制链接地址', en: 'Copy link address' })
    ],
    [role('copy')]
  ],
  selection: [[role('copy'), role('selectAll')], ['page:translateSelection']]
}

/**
 * Whether an action can fire here.
 *
 * The ownership pair follows `browser-manager`, not the labels: `takeOverTab()` sets `agent=false`
 * (an agent tab becomes the user's) and `handBackTab()` sets it back.
 */
const enabledFor = (action: AppAction, context: MenuContext): boolean => {
  switch (action.id) {
    case 'tabs:activate':
      return context.hasTab && !context.isActive
    case 'tabs:close':
      return context.hasTab
    // The one action that is most useful when no tab is open: it brings one back. Requiring a tab
    // here made the palette hide reopen exactly in the state that needs it.
    case 'tabs:reopen':
      return true
    case 'tabs:back':
      return context.hasTab && context.canGoBack
    case 'tabs:forward':
      return context.hasTab && context.canGoForward
    case 'tabs:reload':
      return context.hasTab
    case 'tabs:stop':
      return context.hasTab && context.loading
    case 'tabs:takeOver':
      return context.hasTab && context.ownership === 'agent'
    case 'tabs:handBack':
      return context.hasTab && context.ownership === 'user' && context.originAgent
    case 'tabs:pin':
      // Only the user's own tabs: pinning is a layout choice, and a pinned agent tab would sit in the
      // user's strip while still belonging to the agent, which is the ownership boundary read backwards.
      return context.hasTab && context.ownership === 'user' && !context.pinned
    case 'tabs:unpin':
      return context.hasTab && context.pinned
    case 'tabs:moveToGroup':
      return context.hasTab && context.ownership === 'user' && !context.pinned
    // Page-scoped actions act on the page on screen: with no tab there is nothing to print, find in,
    // zoom, read or bookmark, so the palette must not offer them.
    case 'tabs:split':
    case 'tabs:closeOthers':
    case 'tabs:toggleMute':
    case 'page:print':
    case 'page:viewSource':
    case 'page:devTools':
    case 'page:reader':
    case 'page:translatePage':
    case 'bookmarks:add':
    case 'find:open':
    case 'zoom:in':
    case 'zoom:out':
    case 'zoom:reset':
      return context.hasTab
    default:
      return true
  }
}

/**
 * The actions that can actually fire in this context.
 *
 * The palette draws from the same rule the context menus grey out with, so a row that cannot do
 * anything here ("hand back" on a tab the agent never opened, "unpin" on a tab that is not pinned)
 * is absent from the search results instead of failing after the click.
 */
export const actionsAvailableIn = (source: readonly AppAction[], context: MenuContext): AppAction[] =>
  source.filter((action) => enabledFor(action, context))

/** One action's applicability, for a caller that only holds an id. */
export const actionEnabled = (id: ActionId, context: MenuContext): boolean => {
  const action = actionById(id)
  return action !== undefined && enabledFor(action, context)
}

/**
 * Why a row is grey, as a message key rather than a sentence: this module also runs in main, where the
 * renderer catalogue does not exist. The native page menu ignores it; the drawn tab menu reads it as
 * the row's title, so a disabled item can still be understood.
 */
export type MenuReasonKey =
  | 'menu.reason.noTab'
  | 'menu.reason.active'
  | 'menu.reason.noBack'
  | 'menu.reason.noForward'
  | 'menu.reason.loadingDone'
  | 'menu.reason.pinned'
  | 'menu.reason.notPinned'
  | 'menu.reason.agentTab'
  | 'menu.reason.notAgentTab'
  | 'menu.reason.notUserTab'

const reasonKeyFor = (id: ActionId, context: MenuContext): MenuReasonKey | null => {
  if (!context.hasTab) return id === 'tabs:unpin' ? 'menu.reason.notPinned' : 'menu.reason.noTab'
  switch (id) {
    case 'tabs:activate':
      return context.isActive ? 'menu.reason.active' : null
    case 'tabs:back':
      return context.canGoBack ? null : 'menu.reason.noBack'
    case 'tabs:forward':
      return context.canGoForward ? null : 'menu.reason.noForward'
    case 'tabs:stop':
      return context.loading ? null : 'menu.reason.loadingDone'
    case 'tabs:pin':
      if (context.pinned) return 'menu.reason.pinned'
      return context.ownership === 'user' ? null : 'menu.reason.agentTab'
    case 'tabs:unpin':
      return context.pinned ? null : 'menu.reason.notPinned'
    case 'tabs:moveToGroup':
      if (context.pinned) return 'menu.reason.pinned'
      return context.ownership === 'user' ? null : 'menu.reason.agentTab'
    case 'tabs:takeOver':
      return context.ownership === 'agent' ? null : 'menu.reason.notAgentTab'
    case 'tabs:handBack':
      if (context.ownership === 'agent') return 'menu.reason.notUserTab'
      return context.originAgent ? null : 'menu.reason.notAgentTab'
    default:
      return null
  }
}

export const menuItemsFor = (kind: MenuKind, context: MenuContext): MenuItem[] => {
  const items: MenuItem[] = []

  for (const group of LAYOUT[kind]) {
    let firstInGroup = true
    for (const entry of group) {
      const separated = firstInGroup && items.length > 0
      if (typeof entry === 'string') {
        const action = actionById(entry)
        if (action === undefined) continue
        items.push({
          kind: 'action',
          id: action.id,
          label: action.label,
          accelerator: action.accelerator,
          enabled: enabledFor(action, context),
          reason: reasonKeyFor(action.id, context),
          separated
        })
        firstInGroup = false
        continue
      }
      if ('role' in entry) {
        items.push({ kind: 'role', role: entry.role, label: entry.label, enabled: true, separated })
        firstInGroup = false
        continue
      }
      // Both link rows need the link's address; without one there is nothing to copy and nothing to
      // look at, so the row is absent rather than disabled.
      if (context.linkUrl === '') continue
      if ('quickLook' in entry) {
        items.push({ kind: 'quickLook', label: entry.label, separated })
        firstInGroup = false
        continue
      }
      items.push({ kind: 'clipboard', label: entry.label, text: context.linkUrl, separated })
      firstInGroup = false
    }
  }

  return items
}

export const menuActionIds = (items: readonly MenuItem[]): ActionId[] =>
  items.flatMap((item) => (item.kind === 'action' ? [item.id] : []))

export const firstEnabledIndex = (items: readonly MenuItem[]): number =>
  items.findIndex((item) => (item.kind === 'role' ? item.enabled : true))

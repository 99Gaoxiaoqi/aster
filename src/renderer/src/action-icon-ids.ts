import type { ActionId } from '../../shared/actions'

/**
 * Actions that have a real icon in the sidebar toolbar.
 *
 * Kept apart from the icon imports so a test can check the list without pulling React and an icon
 * package into a Node process. `action-icons.tsx` is typed `Record<ActionIconId, LucideIcon>`, so
 * adding an id here without a matching icon is a compile error rather than a blank button.
 */
export const ACTION_ICON_IDS = [
  'tabs:create',
  'history:open',
  'skills:open',
  'settings:open',
  'tabs:pin',
  'bookmarks:add',
  'bookmarks:open',
  'find:open',
  'page:devTools'
] as const satisfies readonly ActionId[]

export type ActionIconId = (typeof ACTION_ICON_IDS)[number]

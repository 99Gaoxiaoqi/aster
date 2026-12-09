import type { ActionId } from '../../shared/actions'
import { Blocks, Bookmark, Code2, History, Library, Pin, Plus, Search, Settings, type LucideIcon } from 'lucide-react'

import { ACTION_ICON_IDS, type ActionIconId } from './action-icon-ids'

/**
 * The actions that get a real icon in the sidebar toolbar.
 *
 * One map, keyed by the action table's own ids: the toolbar already renders whatever `ACTIONS`
 * contains, so an icon is added here rather than by inventing a second button definition. Actions not
 * in this map fall back to their first character - a text placeholder, never an empty square.
 *
 * Size and stroke are fixed by the toolbar (`16px`, `1.5`), not by each icon; currentColor keeps the
 * hover and disabled states working without a second colour table.
 */
const ICONS: Record<ActionIconId, LucideIcon> = {
  'tabs:create': Plus,
  'history:open': History,
  'skills:open': Blocks,
  'settings:open': Settings,
  'tabs:pin': Pin,
  'bookmarks:add': Bookmark,
  'bookmarks:open': Library,
  'find:open': Search,
  'page:devTools': Code2
}

export const ACTION_ICONS: Partial<Record<ActionId, LucideIcon>> = Object.fromEntries(
  ACTION_ICON_IDS.map((id) => [id, ICONS[id]])
)

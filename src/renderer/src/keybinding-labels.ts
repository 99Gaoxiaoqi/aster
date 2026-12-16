/**
 * The label a keybinding settings row draws.
 *
 * The IPC payload carries the action table's bilingual `{ zh, en }` object, not a pre-rendered
 * string: the language belongs to the renderer, so it is chosen here on every render. The action
 * table stays the source of truth when the id is known; an id this build no longer knows still
 * falls back to the payload's own pair instead of disappearing.
 */
import {
  actionById,
  actionLabel,
  translated,
  type ActionId,
  type Bilingual,
  type LabelLanguage
} from '../../shared/actions'

export interface KeybindingLabelRow {
  readonly id: string
  readonly label: Bilingual
}

export const keybindingRowLabel = (row: KeybindingLabelRow, language: LabelLanguage): string => {
  const action = actionById(row.id as ActionId)
  return action === undefined ? translated(row.label, language) : actionLabel(action, language)
}

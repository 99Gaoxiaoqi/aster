/**
 * User-defined tab groups: the names, colours and collapsed state a person chose.
 *
 * This is deliberately not `tab-groups.ts`. That module answers "what is this page for" from a url and is
 * a view: it never moves a tab. This one answers "which group did the person put this tab in", and the
 * membership lives on the tab (`TabInfo.groupId`). Mixing the two would let a classifier and a user
 * disagree about the same tab, and the user is always right.
 *
 * The colour is an id, not a hex value. The stylesheet owns the actual colour tokens, so the dark theme
 * can change what `rose` looks like without rewriting a persisted session file, and a colour picked on
 * one theme still exists on the other.
 */

import type { TabGroupInfo } from './types'

export type GroupColorId = 'sky' | 'mint' | 'leaf' | 'amber' | 'rose' | 'iris' | 'slate'

/**
 * The palette, in the order the swatches are drawn. Seven is enough to tell groups apart at a glance and
 * few enough that the picker is one row; a free colour wheel would make two groups look alike without
 * anybody noticing, which is the one thing a group colour is for.
 */
export const GROUP_COLORS: ReadonlyArray<{ readonly id: GroupColorId; readonly label: string }> = [
  { id: 'sky', label: '蓝' },
  { id: 'mint', label: '青' },
  { id: 'leaf', label: '绿' },
  { id: 'amber', label: '琥珀' },
  { id: 'rose', label: '玫红' },
  { id: 'iris', label: '紫' },
  { id: 'slate', label: '灰' }
]

export const DEFAULT_GROUP_COLOR: GroupColorId = 'sky'
export const UNNAMED_GROUP = '未命名分组'

/** Long enough for a real name, short enough that the header does not become a second line. */
export const GROUP_NAME_MAX = 40

export const isGroupColor = (value: unknown): value is GroupColorId =>
  typeof value === 'string' && GROUP_COLORS.some((entry) => entry.id === value)

/** Trim, collapse runs of whitespace, and cap the length. An empty result is not a name. */
export const normalizeGroupName = (raw: string): string =>
  raw.replace(/\s+/g, ' ').trim().slice(0, GROUP_NAME_MAX).trim()

/** The CSS value for a stored colour id. Unknown ids fall back rather than rendering as nothing. */
export const groupColorCss = (color: string): string => {
  const known = isGroupColor(color) ? color : DEFAULT_GROUP_COLOR
  return `var(--group-${known})`
}

/**
 * What may come back from disk or over the wire, as a list that can be drawn.
 *
 * Bad entries are dropped by id (no id means nothing can refer to it), but a readable group with a bad
 * name or colour is repaired rather than deleted: deleting a group releases its tabs into "ungrouped",
 * which loses the person's arrangement to fix a cosmetic field.
 */
export const sanitizeGroups = (raw: unknown): TabGroupInfo[] => {
  const seen = new Set<string>()
  const groups: TabGroupInfo[] = []
  if (!Array.isArray(raw)) return groups
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    if (id === '' || seen.has(id)) continue
    const name =
      normalizeGroupName(typeof record.name === 'string' ? record.name : '') || UNNAMED_GROUP
    seen.add(id)
    groups.push({
      id,
      name,
      color: isGroupColor(record.color) ? record.color : DEFAULT_GROUP_COLOR,
      collapsed: record.collapsed === true
    })
  }
  return groups
}

export const renameGroup = (groups: readonly TabGroupInfo[], id: string, name: string): TabGroupInfo[] => {
  const next = normalizeGroupName(name)
  return groups.map((group) => (group.id === id && next !== '' ? { ...group, name: next } : { ...group }))
}

export const recolorGroup = (groups: readonly TabGroupInfo[], id: string, color: string): TabGroupInfo[] =>
  groups.map((group) =>
    group.id === id ? { ...group, color: isGroupColor(color) ? color : DEFAULT_GROUP_COLOR } : { ...group }
  )

export const setGroupCollapsed = (
  groups: readonly TabGroupInfo[],
  id: string,
  collapsed: boolean
): TabGroupInfo[] => groups.map((group) => (group.id === id ? { ...group, collapsed } : { ...group }))

/** Dissolving a group is a group-list operation; the tabs are released by the caller that owns them. */
export const removeGroup = (groups: readonly TabGroupInfo[], id: string): TabGroupInfo[] =>
  groups.filter((group) => group.id !== id).map((group) => ({ ...group }))

/** A copy, because the manager hands this to the renderer and a shared mutable array is one edit away from a bug. */
export const copyGroups = (groups: readonly TabGroupInfo[]): TabGroupInfo[] => groups.map((group) => ({ ...group }))

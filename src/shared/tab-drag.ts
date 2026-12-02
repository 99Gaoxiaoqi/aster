/**
 * The drag model for the tab strip, as a pure function.
 *
 * Dragging is the one tab operation with no natural undo, so the decision is separated from the DOM event:
 * `planTabDrop` says what the new order and membership are, and the caller applies them. A test can then
 * ask the questions a window cannot answer cheaply - what happens when a pinned tile is dropped on a group,
 * or when the thing being dragged is the row it was dropped on.
 *
 * Two invariants, both visible in the return value:
 *
 *   every user tab appears exactly once, in `order`;
 *   agent tabs never move. They are scratch space with their own group, and a user drag that silently
 *   rearranged somebody else's work would be the ownership boundary failing sideways.
 *
 * Pinned tabs live in their own block at the front of the order. That is a canonicalisation, not a display
 * detail: it makes "drop at the end of the pinned strip" a position, and it means saving the order keeps
 * pinned tabs together instead of interleaving them with rows the sidebar draws elsewhere.
 */

export interface DraggableTab {
  readonly id: number
  readonly agent: boolean
  readonly pinned: boolean
  /** The user group the tab belongs to, or null when it is ungrouped. */
  readonly groupId: string | null
}

/**
 * Where a drop landed.
 *
 * `beforeId` is the row the dragged tab should be inserted in front of; null means "at the end of that
 * region". `groupId` is null for ungrouped tabs and ignored for a pinned drop (pinned tabs are never in a
 * user group).
 */
export interface DropTarget {
  readonly pinned: boolean
  readonly groupId: string | null
  readonly beforeId: number | null
}

export interface DropPlan {
  /** Every non-agent tab id, in the order the strip should draw them. */
  readonly order: readonly number[]
  readonly pinned: boolean
  readonly groupId: string | null
}

/** Validate a value that crossed IPC. A malformed target is refused, not defaulted into a move. */
export const normalizeDropTarget = (raw: unknown): DropTarget | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (typeof record.pinned !== 'boolean') return null
  const groupId =
    typeof record.groupId === 'string' && record.groupId.trim() !== '' ? record.groupId.trim() : null
  const beforeId =
    typeof record.beforeId === 'number' && Number.isInteger(record.beforeId) ? record.beforeId : null
  return { pinned: record.pinned, groupId, beforeId }
}

/**
 * The new arrangement, or null when nothing should move.
 *
 * Null is returned for an unknown tab, an agent tab, and a drop onto the dragged row itself. Those are
 * refusals, not errors: a drag that lands nowhere is a common accident, and an exception there would
 * surface as a failed operation for a gesture the user already abandoned.
 */
export const planTabDrop = (
  tabs: readonly DraggableTab[],
  draggedId: number,
  target: DropTarget
): DropPlan | null => {
  const dragged = tabs.find((tab) => tab.id === draggedId)
  if (dragged === undefined || dragged.agent) return null
  if (target.beforeId === draggedId) return null

  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const pinned: number[] = []
  const unpinned: number[] = []
  for (const tab of tabs) {
    if (tab.agent || tab.id === draggedId) continue
    if (tab.pinned) pinned.push(tab.id)
    else unpinned.push(tab.id)
  }

  if (target.pinned) {
    // Into the pinned strip. A pinned tab has no user group, so joining the strip is also leaving one.
    let index = pinned.length
    if (target.beforeId !== null) {
      const found = pinned.indexOf(target.beforeId)
      if (found >= 0) index = found
    }
    pinned.splice(index, 0, draggedId)
    return { order: [...pinned, ...unpinned], pinned: true, groupId: null }
  }

  // Into the ordinary list. The row under the cursor decides which group it joins, so dropping a pinned
  // tile on an ordinary row is how a tile becomes a tab again.
  let index = unpinned.length
  if (target.beforeId !== null) {
    const found = unpinned.indexOf(target.beforeId)
    if (found >= 0) index = found
  } else if (target.groupId !== null) {
    // Dropping on a group header appends to that group rather than to the end of the whole strip.
    let last = -1
    unpinned.forEach((id, position) => {
      const tab = byId.get(id)
      if (tab !== undefined && tab.groupId === target.groupId) last = position
    })
    if (last >= 0) index = last + 1
  }
  unpinned.splice(index, 0, draggedId)
  return { order: [...pinned, ...unpinned], pinned: false, groupId: target.groupId }
}

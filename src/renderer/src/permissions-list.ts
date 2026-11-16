/**
 * Ordering for the remembered-permission list, kept away from the component so both can be exercised
 * without a window. The rows are what the store returned; the order is ours.
 *
 * Ages come from `relative-time`, not from a second copy of the same rounding rule.
 */

import type { ConfirmAction } from '../../shared/types'

export interface PermissionRow {
  origin: string
  action: ConfirmAction
  updatedAt: number
}

/**
 * Group by origin, then sort actions so one origin always lists them the same way.
 *
 * A list rendered in "whatever order the store returned" looks stable until the first revoke, then
 * rearranges itself under the pointer - the row a person was about to click moves.
 */
export const groupByOrigin = (rows: readonly PermissionRow[]): Array<{ origin: string; rows: PermissionRow[] }> => {
  const byOrigin = new Map<string, PermissionRow[]>()
  for (const row of rows) {
    const bucket = byOrigin.get(row.origin)
    if (bucket === undefined) byOrigin.set(row.origin, [row])
    else bucket.push(row)
  }
  return [...byOrigin.entries()]
    .map(([origin, group]) => ({
      origin,
      rows: [...group].sort((left, right) => left.action.localeCompare(right.action))
    }))
    .sort((left, right) => left.origin.localeCompare(right.origin))
}

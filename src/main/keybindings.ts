/**
 * Key overrides: the user's changes to the keyboard map in `src/shared/actions.ts`.
 *
 * The table stays the source of truth for *which* actions exist and what they do; this file only says
 * what key each one answers to now. That split is what keeps a rebind from being a second, silently
 * diverging copy of the action list: an override for an action that no longer exists is dropped with a
 * reason, not kept around to reappear later.
 *
 * Three decisions:
 *
 *   `null` means "deliberately unbound", and it is different from "no override". A user who clears a
 *   key has made a decision; treating that as "fall back to the default" would put the key back on the
 *   next launch, which reads as a setting that does not stick.
 *
 *   A collision is refused, not resolved. Two actions on one key means one of them is dead and the
 *   other looks like it works; picking a winner silently is how somebody loses a shortcut they use
 *   every day.
 *
 *   Only actions that have an accelerator in the table can be rebound. Everything else is reachable
 *   from the palette, and inventing a binding for it here would make the keyboard and the palette
 *   disagree about what exists.
 */

import { ACTIONS, type ActionId, type AppAction } from '../shared/actions'
import { parseAccelerator } from './shortcuts'

/** `null` is unbound; a missing key is "unchanged". */
export type KeyOverrides = Record<string, string | null>

export interface KeybindingProblem {
  readonly id: string
  readonly reason: string
}

const isValidAccelerator = (value: string): boolean => parseAccelerator(value) !== null

/** Accelerators compare by shape, not by string: `ctrl+shift+t` and `CmdOrCtrl+Shift+T` are not equal. */
export const sameAccelerator = (a: string, b: string): boolean => {
  const left = parseAccelerator(a)
  const right = parseAccelerator(b)
  if (left === null || right === null) return a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase()
  return (
    left.key === right.key &&
    left.cmdOrCtrl === right.cmdOrCtrl &&
    left.control === right.control &&
    left.meta === right.meta &&
    left.shift === right.shift &&
    left.alt === right.alt
  )
}

/** Today's key for an action, override first. `null` means the user removed it. */
export const acceleratorFor = (action: AppAction, overrides: KeyOverrides): string | null => {
  const override = overrides[action.id]
  if (override === undefined) return action.accelerator
  return override
}

/**
 * Read `keybindings.json` into something usable.
 *
 * Unknown ids and unparseable accelerators are reported rather than dropped in silence: a file that
 * says `{"page:devtool": "F12"}` and does nothing looks exactly like a file that works.
 */
export const sanitizeOverrides = (raw: unknown): { overrides: KeyOverrides; problems: KeybindingProblem[] } => {
  const overrides: KeyOverrides = {}
  const problems: KeybindingProblem[] = []
  if (raw === null || typeof raw !== 'object') return { overrides, problems }

  const bound = new Map<string, string>()
  for (const action of ACTIONS) {
    if (action.accelerator !== null) bound.set(action.id, action.accelerator)
  }

  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!bound.has(id)) {
      problems.push({ id, reason: '这个动作不存在，或者它本来就没有快捷键' })
      continue
    }
    if (value === null) {
      overrides[id] = null
      continue
    }
    if (typeof value !== 'string' || !isValidAccelerator(value)) {
      problems.push({ id, reason: `"${String(value)}" 不是一个能用的组合键` })
      continue
    }
    overrides[id] = value.trim()
  }

  return { overrides, problems }
}

/**
 * Which actions would end up on the same key, once the overrides are applied.
 *
 * Computed from the effective map, not from the overrides alone: a rebind can collide with an action
 * that was never touched, and that is the collision people actually hit.
 */
export const collisions = (overrides: KeyOverrides): Array<{ accelerator: string; ids: ActionId[] }> => {
  const byKey: Array<{ accelerator: string; id: ActionId }> = []
  for (const action of ACTIONS) {
    const accelerator = acceleratorFor(action, overrides)
    if (accelerator === null) continue
    byKey.push({ accelerator, id: action.id })
  }

  const groups: Array<{ accelerator: string; ids: ActionId[] }> = []
  const used = new Set<number>()
  for (const [index, entry] of byKey.entries()) {
    if (used.has(index)) continue
    const same = byKey
      .map((other, otherIndex) => ({ other, otherIndex }))
      .filter(({ other }) => sameAccelerator(other.accelerator, entry.accelerator))
    if (same.length <= 1) continue
    for (const { otherIndex } of same) used.add(otherIndex)
    groups.push({ accelerator: entry.accelerator, ids: same.map(({ other }) => other.id) })
  }
  return groups
}

/** Whether a set of overrides can be saved at all. */
export const overrideProblem = (overrides: KeyOverrides): string | null => {
  const clash = collisions(overrides)[0]
  if (clash === undefined) return null
  return `${clash.accelerator} 被 ${clash.ids.length} 个动作同时占着，会有一个按不动。`
}

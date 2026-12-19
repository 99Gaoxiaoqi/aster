/**
 * The pure half of reset-to-defaults: comparing stored values with the defaults main sent.
 *
 * Kept out of the React file so a test can call it without a DOM: the settings pane's enabled state
 * is one question - does any resettable key on this page differ from its default - and that question
 * should have one implementation.
 */
import type { SettingsResetTable } from '../../shared/ipc'

/** Structural equality for JSON-shaped values (objects, arrays, primitives). */
export const sameResetValue = (left: unknown, right: unknown): boolean => {
  if (left === right) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((entry, index) => sameResetValue(entry, right[index]))
  }
  if (typeof left !== 'object') return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameResetValue(a[key], b[key]))
}

/** Reads a dotted key (`appearance.theme`, `provider.baseUrl`) out of a settings object. */
export const valueAtSetting = (settings: unknown, key: string): unknown => {
  let cursor: unknown = settings
  for (const part of key.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return cursor
}

/** Key -> default value, built once from the table main answered. */
export const resetDefaultsOf = (table: SettingsResetTable | null): Record<string, unknown> => {
  const defaults: Record<string, unknown> = {}
  for (const entry of table?.entries ?? []) defaults[entry.key] = entry.value
  return defaults
}

/** Whether a value equals the default main reported; unknown keys are never treated as deviated. */
export const isDefaultResetValue = (
  defaults: Record<string, unknown>,
  key: string,
  value: unknown
): boolean => !Object.prototype.hasOwnProperty.call(defaults, key) || sameResetValue(defaults[key], value)

/** Whether any resettable key on `page` differs from its default in the given settings snapshot. */
export const pageIsDeviated = (
  settings: unknown,
  table: SettingsResetTable | null,
  page: string
): boolean => {
  if (table === null || settings === null || settings === undefined) return false
  const keys = table.pages[page] ?? []
  return keys.some((key) => {
    const entry = table.entries.find((candidate) => candidate.key === key)
    if (entry === undefined) return false
    return !sameResetValue(valueAtSetting(settings, key), entry.value)
  })
}

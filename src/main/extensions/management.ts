/**
 * The browser's own extensions as `chrome.management` sees them.
 *
 * One mapping with two jobs: tell an extension what is installed (name, version, what it may do),
 * and say what changed so a manager extension can react. Both are pure functions over a row that the
 * ExtensionManager already produces, so the answer is always the same list the settings page shows.
 */
import type { InstalledExtension } from '../../shared/extensions'

import type { LocalManifest } from './manifest'

/** A row plus what chrome.management needs that the settings list does not carry. */
export interface ManagedRow extends InstalledExtension {
  manifest?: LocalManifest
  /** Its options page as a url, when it is loaded and declares one. */
  optionsUrl?: string | null
}

export interface ManagementEvent {
  name: 'management.onInstalled' | 'management.onUninstalled' | 'management.onEnabled' | 'management.onDisabled'
  args: unknown[]
}

/** chrome.management.ExtensionInfo. */
export const extensionInfo = (row: ManagedRow): Record<string, unknown> => {
  const manifest = row.manifest
  const declared = manifest?.permissions ?? []
  const permissions = declared.filter((permission) => !permission.includes('://') && permission !== '<all_urls>')
  const hosts = [
    ...(manifest?.host_permissions ?? []),
    ...declared.filter((permission) => permission.includes('://') || permission === '<all_urls>')
  ]
  const icons = Object.keys(manifest?.icons ?? {})
    .map(Number)
    .filter((size) => Number.isFinite(size) && size > 0)
    .sort((a, b) => a - b)
    .map((size) => ({ size, url: `crx://extension-icon/${row.id}/${size}/1` }))
  return {
    id: row.id,
    name: row.name,
    shortName: row.name,
    description: row.description,
    version: row.version,
    mayDisable: true,
    mayEnable: row.missingFiles !== true,
    enabled: row.enabled,
    ...(row.enabled ? {} : { disabledReason: 'unknown' }),
    isApp: false,
    type: 'extension',
    offlineEnabled: false,
    optionsUrl: row.optionsUrl ?? '',
    homepageUrl: '',
    icons,
    permissions,
    hostPermissions: hosts,
    installType: row.fromStore ? 'normal' : 'development',
    availableLaunchTypes: []
  }
}

/**
 * The management events between two lists: one new is installed, one gone uninstalled (by id), one
 * turned on or off enabled or disabled. Order is the list's, so a listener that acts on the first
 * event sees the same sequence twice.
 */
export const managementEvents = (
  before: readonly ManagedRow[],
  after: readonly ManagedRow[]
): ManagementEvent[] => {
  const was = new Map(before.map((row) => [row.id, row]))
  const now = new Map(after.map((row) => [row.id, row]))
  const events: ManagementEvent[] = []
  for (const [id, row] of now) {
    const old = was.get(id)
    if (old === undefined) events.push({ name: 'management.onInstalled', args: [extensionInfo(row)] })
    else if (old.enabled !== row.enabled) {
      events.push({
        name: row.enabled ? 'management.onEnabled' : 'management.onDisabled',
        args: [extensionInfo(row)]
      })
    }
  }
  for (const id of was.keys()) {
    if (!now.has(id)) events.push({ name: 'management.onUninstalled', args: [id] })
  }
  return events
}

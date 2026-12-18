/**
 * `chrome.tabs.group`, `chrome.tabGroups.*` and `chrome.proxy.settings.*`, lifted out of `shims.ts`
 * whole (`#108` cut 2 of six).
 *
 * Same shape as cut 1: the method bodies below are the ones `shims.ts` had, line for line, and they
 * reach the app through `this.host` / `this.broadcast` / `this.windowId`. Only the visibility keyword
 * changed (`private` -> `protected`), because a base class's private members are invisible to the
 * subclass that calls them.
 *
 * `groupsChanged` came along because it is this family's event half: it reads the group snapshot and
 * builds `tabGroups.*` payloads with the same three helpers, so leaving it behind would have meant
 * exporting `apiGroupId` and `chromeGroup` as two extra entry points into this file.
 *
 * Scope, because it must not be overread: there is no runtime baseline for this cut at all. The
 * 24-case snapshot covers bookmarks, history and sessions only; `invoke` and this assembly layer have
 * no baseline because `shims.ts` imports `electron` at module top.
 */
import type { TabGroupInfo } from '../../shared/types'
import { DEFAULT_GROUP_COLOR } from '../../shared/user-groups'
import { proxySettingsOf } from './chrome-proxy'
import { BookmarksAndHistoryShim } from './shims-bookmarks'
import type { Caller, ShimsHost } from './shims-host'


/** One or many Chrome tab ids, deduplicated: the API accepts both spellings. */
const uniqueIds = (value: number | number[] | undefined): number[] => {
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value]
  const out: number[] = []
  for (const id of list) {
    if (Number.isInteger(id) && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * Chrome's tab-group ids are numbers; Aster's are `g<n>` strings that the tab strip persists.
 * The numeric form is what extensions store and pass back, so it has to be stable across a restart;
 * a restored group keeps `g<n>`, and the fallback hash is only for a hand-edited session file.
 */
const apiGroupId = (id: string): number => {
  const numbered = /^g(\d+)$/.exec(id)
  if (numbered !== null) return Number(numbered[1])
  let hash = 0
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0
  }
  return (hash % 2_000_000_000) + 1
}

/** Chrome's palette to Aster's: same intent, different names. */
const ASTER_COLOR_OF: Record<string, string> = Object.fromEntries([
  ['grey', 'slate'], // colour-literal:ok grey Chrome's group colour name, translated to an Aster palette id
  ['blue', 'sky'], // colour-literal:ok blue Chrome's group colour name, translated to an Aster palette id
  ['cyan', 'mint'],
  ['green', 'leaf'], // colour-literal:ok green Chrome's group colour name, translated to an Aster palette id
  ['yellow', 'amber'], // colour-literal:ok yellow Chrome's group colour name, translated to an Aster palette id
  ['red', 'rose'], // colour-literal:ok red Chrome's group colour name, translated to an Aster palette id
  ['pink', 'rose'], // colour-literal:ok pink Chrome's group colour name, translated to an Aster palette id
  ['purple', 'iris'], // colour-literal:ok purple Chrome's group colour name, translated to an Aster palette id
  ['orange', 'amber'] // colour-literal:ok orange Chrome's group colour name, translated to an Aster palette id
])

const CHROME_COLOR_OF: Record<string, string> = Object.fromEntries([
  ['sky', 'blue'], // colour-literal:ok blue the reverse translation, back to Chrome's name
  ['mint', 'cyan'],
  ['leaf', 'green'], // colour-literal:ok green the reverse translation, back to Chrome's name
  ['amber', 'yellow'], // colour-literal:ok yellow the reverse translation, back to Chrome's name
  ['rose', 'red'], // colour-literal:ok red the reverse translation, back to Chrome's name
  ['iris', 'purple'], // colour-literal:ok purple the reverse translation, back to Chrome's name
  ['slate', 'grey'] // colour-literal:ok grey the reverse translation, back to Chrome's name
])

const asterColorOf = (color: unknown): string => ASTER_COLOR_OF[String(color)] ?? DEFAULT_GROUP_COLOR

const chromeGroup = (group: TabGroupInfo, windowId: number): Record<string, unknown> => ({
  id: apiGroupId(group.id),
  collapsed: group.collapsed,
  color: CHROME_COLOR_OF[group.color] ?? 'grey', // colour-literal:ok grey Chrome's unknown-colour fallback
  title: group.name,
  windowId
})

/**
 * The part of `ExtensionShims` that answers `chrome.tabs.group`, `chrome.tabGroups` and
 * `chrome.proxy`. It keeps the group snapshot the way `groupsChanged` needs it: the events report
 * the difference, not the whole list.
 */
export abstract class TabsGroupsProxyShim extends BookmarksAndHistoryShim {
  protected groupSnapshot = new Map<number, TabGroupInfo>()

  // --- tabs and tab groups ------------------------------------------------

  protected tabStrip(): NonNullable<ShimsHost['tabs']> {
    const tabs = this.host.tabs
    if (tabs === undefined) throw new Error('Tabs are not available in this session')
    return tabs
  }

  protected groupOfId(apiId: number): TabGroupInfo | null {
    return this.tabStrip().groups().find((group) => apiGroupId(group.id) === apiId) ?? null
  }

  protected visibleGroup(apiId: number): TabGroupInfo {
    const group = this.groupOfId(apiId)
    if (group === null || !this.tabStrip().visible(group.id)) {
      throw new Error(`No group with id: ${apiId}.`)
    }
    return group
  }

  protected tabs(caller: Caller, method: string, args: unknown[]): unknown {
    const tabs = this.tabStrip()
    switch (method) {
      case 'tabs.group': {
        const options = (args[0] ?? {}) as {
          tabIds?: number | number[]
          groupId?: number
          createProperties?: { windowId?: number }
        }
        const ids = uniqueIds(options.tabIds)
        if (ids.length === 0) throw new Error('No tabs to group.')
        for (const id of ids) {
          if (tabs.forWebContents(id) === null) throw new Error(`No tab with id: ${id}.`)
        }
        let group: TabGroupInfo
        if (options.groupId !== undefined) {
          group = this.visibleGroup(options.groupId)
        } else {
          // Chrome lets an unnamed group exist; Aster's tab strip draws a name, so the default is
          // "Group" rather than an empty label the user cannot see or select.
          const created = tabs.createGroup('Group', DEFAULT_GROUP_COLOR)
          if (created === null) throw new Error('The group could not be created.')
          group = created
        }
        tabs.assignGroup(ids, group.id)
        return apiGroupId(group.id)
      }
      case 'tabs.ungroup': {
        const ids = uniqueIds(args[0] as number | number[] | undefined)
        for (const id of ids) {
          if (tabs.forWebContents(id) === null) throw new Error(`No tab with id: ${id}.`)
        }
        if (ids.length > 0) tabs.assignGroup(ids, null)
        return undefined
      }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  protected tabGroups(caller: Caller, method: string, args: unknown[]): unknown {
    const tabs = this.tabStrip()
    switch (method) {
      case 'tabGroups.get':
        return chromeGroup(this.visibleGroup(Number(args[0])), this.windowId())
      case 'tabGroups.query': {
        const query = (args[0] ?? {}) as Partial<{ title: string; color: string; collapsed: boolean; windowId: number }>
        return tabs
          .groups()
          .filter((group) => tabs.visible(group.id))
          .map((group) => chromeGroup(group, this.windowId()))
          .filter((group) => {
            if (query.windowId !== undefined && group['windowId'] !== query.windowId) return false
            if (query.collapsed !== undefined && group['collapsed'] !== query.collapsed) return false
            if (query.color !== undefined && group['color'] !== query.color) return false
            if (query.title !== undefined) {
              // Chrome treats the title as a regular expression; a literal that is not one matches nothing.
              try {
                if (!new RegExp(query.title).test(String(group['title']))) return false
              } catch {
                return false
              }
            }
            return true
          })
      }
      case 'tabGroups.update': {
        const group = this.visibleGroup(Number(args[0]))
        const changes = (args[1] ?? {}) as { title?: string; color?: string; collapsed?: boolean }
        if (changes.title !== undefined) tabs.renameGroup(group.id, changes.title)
        if (changes.color !== undefined) tabs.setGroupColor(group.id, asterColorOf(changes.color))
        if (changes.collapsed !== undefined) tabs.setGroupCollapsed(group.id, changes.collapsed === true)
        return chromeGroup(this.groupOfId(Number(args[0])) ?? group, this.windowId())
      }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  protected windowId(): number {
    return this.host.windowId?.() ?? 0
  }

  /**
   * Groups changed - by an extension, or by the user in the tab strip. The difference is what the
   * events say, because Chrome's listeners are told about changes, not about the whole list.
   */
  groupsChanged(groups: readonly TabGroupInfo[], quiet = false): void {
    const after = new Map<number, TabGroupInfo>()
    for (const group of groups) after.set(apiGroupId(group.id), group)
    for (const [id, group] of after) {
      const before = this.groupSnapshot.get(id)
      if (before === undefined) {
        if (!quiet) this.broadcast('tabGroups.onCreated', [chromeGroup(group, this.windowId())], 'tabGroups')
      } else if (
        !quiet &&
        (before.name !== group.name ||
          before.color !== group.color ||
          before.collapsed !== group.collapsed)
      ) {
        this.broadcast('tabGroups.onUpdated', [chromeGroup(group, this.windowId())], 'tabGroups')
      }
    }
    if (!quiet) {
      for (const id of this.groupSnapshot.keys()) {
        if (!after.has(id)) this.broadcast('tabGroups.onRemoved', [id], 'tabGroups')
      }
    }
    this.groupSnapshot = after
  }

  // --- proxy ---------------------------------------------------------------

  protected proxy(caller: Caller, method: string, args: unknown[]): unknown {
    const proxy = this.host.proxy
    if (proxy === undefined) throw new Error('Proxy settings are not available in this session')
    switch (method) {
      case 'proxy.settings.get': {
        const current = proxy.get(caller.extensionId)
        return { ...current, incognitoSpecific: false }
      }
      case 'proxy.settings.set': {
        const input = args[0] as { value?: unknown; scope?: unknown } | undefined
        const next = proxySettingsOf(input?.value)
        if (next === null) throw new Error('Invalid proxy configuration.')
        if (!proxy.set(caller.extensionId, next, input?.scope)) {
          throw new Error('The proxy configuration was refused.')
        }
        return undefined
      }
      case 'proxy.settings.clear': {
        const input = args[0] as { scope?: unknown } | undefined
        if (!proxy.clear(caller.extensionId, input?.scope)) throw new Error('The proxy configuration was refused.')
        return undefined
      }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }
}

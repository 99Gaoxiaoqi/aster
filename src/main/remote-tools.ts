/**
 * The remote session's tool surface, confined to one Profile.
 *
 * Every call is answered from the tabs of the Profile the session was opened for. A tab id is
 * checked against that Profile on every call rather than trusted from `list_tabs`: ids are
 * sequential and guessable, and "it was not in the list I showed you" is not a boundary - the check
 * is. Private tabs have no Profile, so they are outside every session by construction.
 *
 * The tool list itself lives in shared/remote.ts, where the allowlist is reviewed and the refusal
 * is tested; this file only executes what that list allows.
 */

import type { TabInfo } from '../shared/types'
import { REMOTE_TOOL_SPECS, isRemoteWebAddress, remoteRefusal, type RemoteToolSpec } from '../shared/remote'
import type { ExternalGrant } from './tab-ownership'

/** What a remote session needs from the browser. */
export interface RemoteBrowser {
  listTabs(): TabInfo[]
  readTab(id?: number, maxChars?: number): Promise<unknown>
  screenshotTab(id?: number): Promise<unknown>
  accessibleToCaller(caller: string, id: number, grant?: ExternalGrant): boolean
  ownsTab(caller: string, id: number): boolean
  releaseOwner?(caller: string): void
  openAgentTab(url: string, group?: string, profileId?: string, owner?: string): Promise<TabInfo>
  navigateAgentTab(id: number, url: string): Promise<TabInfo>
  closeAgentTab(id: number): Promise<{ closed: boolean }>
}

export interface RemoteToolSession {
  listTools(): readonly RemoteToolSpec[]
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>
  close(): Promise<void>
}

export interface RemoteToolsOptions {
  /** The Profile this session may drive, and the only one its tabs come from. */
  profileId: string
  /** The server-issued `external:<mcp-session-id>` identity, never a client-supplied name. */
  caller: string
  browser: RemoteBrowser
  /** A line for the audit log: tool name, outcome. Never an argument. */
  log?(event: { tool: string; ok: boolean; reason?: string }): void
  /** A call beginning or ending on a tab: the visual layer's only source for an outside client. */
  activity?(event: { phase: 'start' | 'end'; tool: string; tabId: number; ok: boolean }): void
  /** The session ended (by the client, the key, the Profile, or Stop). */
  onClose?(): void
}

/** A tab as the remote agent sees it: enough to choose and drive, nothing about who else is browsing. */
export interface RemoteTab {
  id: number
  title: string
  url: string
  agent: boolean
}

const numberArg = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`${name} must be a tab id.`)
  return value
}

const textArg = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} must be a non-empty string.`)
  return value
}

export function createRemoteTools(options: RemoteToolsOptions): RemoteToolSession {
  const { profileId, caller, browser } = options
  const grant: ExternalGrant = { caller, profile: profileId }
  let closed = false

  /** The tab, only if it is in this session's Profile, a web page, and in the session grant's reach. */
  const tabInProfile = (tabId: unknown): TabInfo => {
    const id = numberArg(tabId, 'tabId')
    const tab = browser.listTabs().find((candidate) => candidate.id === id)
    if (tab === undefined) throw new Error(`There is no tab ${id}.`)
    if (tab.private === true || tab.profileId !== profileId) {
      throw new Error(`Tab ${id} is not in this remote session’s Profile.`)
    }
    // A tab showing a local file or the browser's own pages is not a web page: reading it would hand
    // the remote agent this computer's disk or Aster's internals, which remote access never exposes.
    if (tab.url !== '' && !isRemoteWebAddress(tab.url)) {
      throw new Error(`Tab ${id} is not a web page, so it cannot be used over remote access.`)
    }
    if (!browser.accessibleToCaller(caller, id, grant)) {
      throw new Error('That tab is not accessible to this remote session.')
    }
    return tab
  }

  const execute = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    if (name === 'list_tabs') {
      return browser
        .listTabs()
        .filter(
          (tab) =>
            tab.private !== true &&
            tab.profileId === profileId &&
            (tab.url === '' || isRemoteWebAddress(tab.url)) &&
            browser.accessibleToCaller(caller, tab.id, grant)
        )
        .map((tab): RemoteTab => ({ id: tab.id, title: tab.title, url: tab.url, agent: tab.agent }))
    }
    if (name === 'read_tab') {
      tabInProfile(args.tabId)
      const maxChars = typeof args.maxChars === 'number' ? args.maxChars : undefined
      return browser.readTab(numberArg(args.tabId, 'tabId'), maxChars)
    }
    if (name === 'screenshot_tab') {
      tabInProfile(args.tabId)
      return browser.screenshotTab(numberArg(args.tabId, 'tabId'))
    }
    if (name === 'open_tab') {
      const url = textArg(args.url, 'url')
      const group = typeof args.group === 'string' && args.group.trim() !== '' ? args.group.trim() : 'Remote'
      return browser.openAgentTab(url, group, profileId, caller)
    }
    if (name === 'navigate_tab') {
      const tab = tabInProfile(args.tabId)
      if (!browser.ownsTab(caller, tab.id)) {
        throw new Error('A remote session can only navigate a tab it opened.')
      }
      return browser.navigateAgentTab(tab.id, textArg(args.url, 'url'))
    }
    if (name === 'close_tab') {
      const tab = tabInProfile(args.tabId)
      if (!browser.ownsTab(caller, tab.id)) {
        throw new Error('A remote session can only close a tab it opened.')
      }
      return browser.closeAgentTab(tab.id)
    }
    throw new Error(`${name} isn’t available over remote access.`)
  }

  return {
    listTools: () => REMOTE_TOOL_SPECS,
    async callTool(name, args) {
      if (closed) throw new Error('This remote session has ended.')
      const refusal = remoteRefusal(name, args)
      if (refusal !== null) {
        options.log?.({ tool: name, ok: false, reason: refusal })
        throw new Error(refusal)
      }
      const tabId = typeof args.tabId === 'number' && Number.isInteger(args.tabId) ? args.tabId : null
      if (tabId !== null) options.activity?.({ phase: 'start', tool: name, tabId, ok: true })
      try {
        const value = await execute(name, args)
        if (tabId !== null) options.activity?.({ phase: 'end', tool: name, tabId, ok: true })
        options.log?.({ tool: name, ok: true })
        return value
      } catch (error) {
        if (tabId !== null) options.activity?.({ phase: 'end', tool: name, tabId, ok: false })
        options.log?.({ tool: name, ok: false, reason: error instanceof Error ? error.message : String(error) })
        throw error
      }
    },
    async close() {
      if (closed) return
      closed = true
      options.onClose?.()
    }
  }
}

import type { WebContentsView } from 'electron'
import type { ShellPage } from '../shared/pages'

/**
 * One tab, as the manager and the store both see it.
 *
 * Moved out of `browser-manager.ts` in #176 so `TabStore` can hold the map without importing the
 * manager (which imports the store). A type-only move: every field and comment is unchanged.
 */
export interface TabRecord {
  id: number
  view: WebContentsView
  title: string
  url: string
  displayUrl: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  agent: boolean
  /** Whether the agent opened this tab. Survives a take-over; `agent` is the current owner. */
  agentOwned: boolean
  /** The session that currently owns this tab; user-created and legacy tabs are 'user'. */
  owner: string
  /** The session that opened it; survives a user take-over. */
  openedBy?: string
  group: string
  color: string
  crashed: boolean
  muted: boolean
  private: boolean
  /** The profile whose session this tab browses in; null for a private tab, which has no profile. */
  profileId: string | null
  /** Fixed to the sidebar's tile strip. Independent of ownership: it changes where a tab is drawn. */
  pinned: boolean
  /** A user group id, or '' for ungrouped. Separate from `group`, which is the agent's own label. */
  groupId: string
  /**
   * The shell page this tab shows, or null for an ordinary document.
   *
   * Not a document at all: the view exists (a tab has one) but is never put in front, and the renderer
   * draws the page in the content rectangle instead. `url` still names it, so the address bar, the
   * session file and the closed-tab stack treat it as a tab like any other.
   */
  shellPage: ShellPage | null
  /** Set when the tab was unloaded for being idle; the url to come back to. */
  suspendedUrl: string | null
  /** Last time this tab was the active one, used by the idle sweep. */
  lastActiveAt: number
}
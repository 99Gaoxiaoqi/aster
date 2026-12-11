/**
 * Applying an organise proposal to real tabs, and putting them back.
 *
 * The split between "decide" and "do" is the whole design (see `shared/tab-organize.ts`): this module is
 * the only place that touches tabs, and it does so in three named steps - apply, undo, and nothing else.
 * A suggest call that reached this module would already be a bug, so the IPC handlers are wired so it
 * cannot: suggestion reads tabs, application writes them.
 *
 * Undo is a snapshot, not a recomputation. Recomputing "what the groups were" would give an answer that
 * looks right until somebody renamed a group in between; the snapshot is what was true at the moment the
 * person pressed apply, which is the thing they asked to undo.
 */
import type { TabGroupInfo, TabInfo } from '../shared/types'
import {
  buildNamingPrompt,
  parseNamingReply,
  proposeFromTabs,
  type AppliedGroups,
  type OrganizeCandidate,
  type OrganizeProposal,
  type OrganizeResult
} from '../shared/tab-organize'

/** What this module needs from the browser. Narrow on purpose: a fake is three functions, not a window. */
export interface OrganizePort {
  listTabs: () => readonly TabInfo[]
  listGroups: () => readonly TabGroupInfo[]
  createGroup: (name: string, color: string) => TabGroupInfo | null
  assignGroup: (contentsIds: readonly number[], groupId: string | null) => boolean
  removeGroup: (id: string) => readonly TabGroupInfo[]
}

/**
 * Every tab, mapped to what a proposal needs.
 *
 * The filtering happens in `proposeFromTabs`, not here, because the panel has to be able to say how many
 * tabs were left out and why - and a count computed after a filter is always zero.
 */
export const candidatesOf = (tabs: readonly TabInfo[]): OrganizeCandidate[] =>
  tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    url: tab.url,
    private: tab.private === true,
    pinned: tab.pinned === true
  }))

export type { AppliedGroups } from '../shared/tab-organize'

export interface UndoSnapshot {
  /** Every tab's group before the apply, including the ones that were already grouped. Empty string = none. */
  readonly previous: ReadonlyArray<{ readonly id: number; readonly groupId: string }>
  /** The groups this apply created, in creation order. Only these are removed on undo. */
  readonly createdGroupIds: readonly string[]
}

export type ApplyResult =
  | { readonly ok: true; readonly applied: AppliedGroups; readonly undo: UndoSnapshot }
  | { readonly ok: false; readonly reason: string }

/**
 * Creates the groups, then moves the tabs.
 *
 * Order matters: a group has to exist before a tab can point at it, and if creating one fails the whole
 * apply stops rather than leaving a half-grouped window. The tabs it already moved are restored from the
 * snapshot taken just before, so a failure leaves the window as it was.
 */
export const applyProposal = (proposal: OrganizeProposal, port: OrganizePort): ApplyResult => {
  const tabs = port.listTabs()
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))

  // The colour is already typed as a `GroupColorId` by `PURPOSE_COLOR`, so there is nothing to re-check:
  // a guard here would be a check that cannot fail, and one that cannot fail is a check nobody reads.
  const plan = proposal.groups
    .map((group) => ({
      name: group.name,
      color: group.color,
      ids: group.tabIds.filter((id) => byId.has(id))
    }))
    .filter((group) => group.ids.length > 0)

  if (plan.length === 0) return { ok: false, reason: 'nothing-to-apply' }

  const snapshot: UndoSnapshot = {
    previous: tabs.map((tab) => ({ id: tab.id, groupId: tab.groupId ?? '' })),
    createdGroupIds: []
  }
  const created: string[] = []
  const applied: Array<{ id: string; name: string; tabs: number }> = []

  for (const group of plan) {
    const made = port.createGroup(group.name, group.color)
    if (made === null) {
      // Roll back what this call already did, so a refusal is not also a partial rearrangement.
      for (const id of [...created].reverse()) port.removeGroup(id)
      for (const entry of snapshot.previous) port.assignGroup([entry.id], entry.groupId === '' ? null : entry.groupId)
      return { ok: false, reason: `group-not-created:${group.name}` }
    }
    created.push(made.id)
    port.assignGroup(group.ids, made.id)
    applied.push({ id: made.id, name: made.name, tabs: group.ids.length })
  }

  return {
    ok: true,
    applied: { groups: applied, assigned: applied.reduce((total, group) => total + group.tabs, 0) },
    undo: { previous: snapshot.previous, createdGroupIds: created }
  }
}

/**
 * Puts every tab back where it was, then removes the groups this apply created.
 *
 * The order is the reverse of apply for the same reason: a tab pointing at a removed group would be a tab
 * with a dangling id, and the tab list would show it under a heading that no longer exists.
 */
export const undoApply = (snapshot: UndoSnapshot, port: OrganizePort): { ok: boolean; restored: number } => {
  let restored = 0
  for (const entry of snapshot.previous) {
    if (port.assignGroup([entry.id], entry.groupId === '' ? null : entry.groupId)) restored += 1
  }
  for (const id of [...snapshot.createdGroupIds].reverse()) port.removeGroup(id)
  return { ok: true, restored }
}

/**
 * One suggestion: classify, then name.
 *
 * The two steps are separate on purpose. Classification cannot fail - it is a pure function over urls - so
 * the proposal always exists; naming is the only step that can fail, and when it does the proposal keeps the
 * labels it already had and says so. A model outage therefore costs a nicer word, not the feature, and the
 * panel never has to tell the person "nothing could be grouped" while a grouping was sitting there.
 */
/**
 * How long a name may take before the proposal goes ahead without one.
 *
 * Found the way these things are found: the dialog sat on "grouping…" and never moved, because the model
 * call never settled - not rejected, not resolved. A promise that never settles is indistinguishable from
 * work in progress on screen, so the person waits for an answer that is not coming. Twelve seconds is
 * longer than a short naming turn and shorter than anyone's patience.
 */
export const NAMING_DEADLINE_MS = 12_000

const withDeadline = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms}ms`)), ms)
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

export const suggestGroups = async (
  tabs: readonly TabInfo[],
  callModel: (request: { system: string; prompt: string }) => Promise<string>
): Promise<OrganizeResult> => {
  const base = proposeFromTabs(candidatesOf(tabs))
  if (!base.ok) return base
  let reply: string
  try {
    reply = await withDeadline(callModel(buildNamingPrompt(base.proposal)), NAMING_DEADLINE_MS)
  } catch (error) {
    return { ...base, note: `model-unavailable: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (reply.trim() === '') return { ...base, note: 'model-unavailable: empty reply' }
  const parsed = parseNamingReply(reply, base.proposal)
  return { ok: true, proposal: parsed.proposal, named: parsed.named }
}

/**
 * The proposals this process has made, one per window, plus the last undo.
 *
 * Kept on this side because the renderer must not be able to say *which* tabs to move: it asks for a
 * proposal, it gets a description, and "apply" means "apply the one you were shown". A renderer able to
 * send its own group list would be a second, unaudited way to rearrange somebody's tabs.
 *
 * A proposal is dropped when the window's tabs change, because a proposal describes tab ids, and ids are
 * the one thing that survive badly: closing tab 4 and opening a new one gives the new tab an id the old
 * proposal never saw. Applying then would move the wrong tabs, quietly.
 */
export class OrganizeSessions {
  private readonly state = new WeakMap<
    object,
    { proposal: OrganizeProposal; ids: string; undo: UndoSnapshot | null }
  >()

  private static keyOf(port: OrganizePort): string {
    return port
      .listTabs()
      .map((tab) => tab.id)
      .join(',')
  }

  async suggest(
    port: OrganizePort,
    callModel: (request: { system: string; prompt: string }) => Promise<string>
  ): Promise<OrganizeResult> {
    const result = await suggestGroups(port.listTabs(), callModel)
    if (result.ok) {
      this.state.set(port as object, { proposal: result.proposal, ids: OrganizeSessions.keyOf(port), undo: null })
    }
    return result
  }

  apply(port: OrganizePort): { ok: boolean; reason?: string; applied?: AppliedGroups } {
    const entry = this.state.get(port as object)
    if (entry === undefined) return { ok: false, reason: 'no-proposal' }
    if (entry.ids !== OrganizeSessions.keyOf(port)) {
      this.state.delete(port as object)
      return { ok: false, reason: 'stale-proposal' }
    }
    const applied = applyProposal(entry.proposal, port)
    if (!applied.ok) return { ok: false, reason: applied.reason }
    this.state.set(port as object, { ...entry, undo: applied.undo })
    return { ok: true, applied: applied.applied }
  }

  undo(port: OrganizePort): { ok: boolean; restored: number } {
    const entry = this.state.get(port as object)
    if (entry?.undo === undefined || entry.undo === null) return { ok: false, restored: 0 }
    const result = undoApply(entry.undo, port)
    this.state.delete(port as object)
    return result
  }
}
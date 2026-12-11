/**
 * Organising tabs by what they are for, with a person in the loop.
 *
 * Two modules already answer part of this question, and this one owns neither of them:
 *
 *   `tab-groups.ts` decides **which tabs belong together** from the url alone. That stays the only
 *   classifier: a second one, model-shaped or not, would eventually disagree with this one, and the person
 *   would be looking at one tab list that two rules describe differently.
 *
 *   `user-groups.ts` decides what a group is called, how it is coloured and what it is called when the
 *   person has not named it. Those constants are reused here rather than re-typed.
 *
 * What is left for this module is the thing neither of them does: turning the *view* into an *action*, in
 * the shape the card asks for - a proposal that moves nothing, an application that moves everything, and an
 * undo that puts it back. Membership comes from the classifier; the model only supplies **names**, because a
 * short human name ("采购比价") is the one thing a url rule cannot produce.
 */
import { groupTabs } from './tab-groups'
import type { TabPurpose } from './tab-groups'
import type { GroupColorId } from './user-groups'
import { GROUP_NAME_MAX, UNNAMED_GROUP } from './user-groups'

/** The minimum a tab has to expose to be grouped. */
export interface OrganizeCandidate {
  readonly id: number
  readonly title: string
  readonly url: string
  readonly private?: boolean
  readonly pinned?: boolean
}

/** One group in a proposal: the classifier's purpose, the name it will be given, and its tabs. */
export interface ProposedGroup {
  readonly purpose: TabPurpose
  readonly name: string
  readonly color: GroupColorId
  readonly tabIds: readonly number[]
}

export interface OrganizeProposal {
  readonly groups: readonly ProposedGroup[]
  /** Tabs that would stay where they are: no group, or a group the person should not be moved out of. */
  readonly ungrouped: readonly number[]
  /** Tabs left out of the proposal entirely, with the reason, so the panel can say it out loud. */
  readonly skipped: { readonly privateTabs: number; readonly pinnedTabs: number }
}

export type OrganizeFailure = 'no-tabs' | 'too-few-groups' | 'too-few-tabs'

export type OrganizeResult =
  | { readonly ok: true; readonly proposal: OrganizeProposal; readonly named: boolean; readonly note?: string }
  | { readonly ok: false; readonly reason: OrganizeFailure }

/** Below this a "group" is a heading over one tab. The classifier says the same thing with `fewer-than-two`. */
export const MIN_GROUPS_TO_ORGANISE = 2

/** Fewer tabs than this cannot fill two groups without inventing one. */
export const MIN_TABS_TO_ORGANISE = 3

/**
 * One colour per purpose, fixed.
 *
 * Fixed rather than positional: a colour that depends on how many groups came before it changes meaning the
 * next time a tab is opened, and "the green one" is how a person finds a group again.
 */
export const PURPOSE_COLOR: Readonly<Record<TabPurpose, GroupColorId>> = {
  code: 'iris',
  docs: 'sky',
  work: 'leaf',
  social: 'amber',
  shopping: 'rose',
  media: 'mint',
  other: 'slate'
}

/**
 * The tabs a proposal may mention: never private, never pinned.
 *
 * Private is excluded because this decision ends in a model call that describes what somebody is reading.
 * Pinned is excluded for a duller reason: `BrowserManager.assignGroup` skips pinned tabs, so a proposal that
 * named one would show a tab as grouped and then not move it - the one failure this feature must not have.
 */
export const organizersOf = (tabs: readonly OrganizeCandidate[]): OrganizeCandidate[] =>
  tabs.filter((tab) => tab.private !== true && tab.pinned !== true)

/**
 * The proposal, computed with no model call at all.
 *
 * Everything except the names already exists here, which is why a model outage degrades the names rather
 * than the feature: the fallback is the view the person has been looking at, not an empty panel.
 */
export const proposeFromTabs = (tabs: readonly OrganizeCandidate[]): OrganizeResult => {
  const candidates = organizersOf(tabs)
  if (candidates.length === 0) return { ok: false, reason: 'no-tabs' }
  if (candidates.length < MIN_TABS_TO_ORGANISE) return { ok: false, reason: 'too-few-tabs' }

  const groups = groupTabs(candidates)
  if (groups.length < MIN_GROUPS_TO_ORGANISE) return { ok: false, reason: 'too-few-groups' }

  const grouped = new Set(groups.flatMap((group) => group.tabs.map((tab) => tab.id)))
  return {
    ok: true,
    named: false,
    proposal: {
      groups: groups.map((group) => ({
        purpose: group.purpose,
        name: group.label,
        color: PURPOSE_COLOR[group.purpose],
        tabIds: group.tabs.map((tab) => tab.id)
      })),
      ungrouped: candidates.filter((tab) => !grouped.has(tab.id)).map((tab) => tab.id),
      skipped: {
        privateTabs: tabs.filter((tab) => tab.private === true).length,
        pinnedTabs: tabs.filter((tab) => tab.private !== true && tab.pinned === true).length
      }
    }
  }
}

/**
 * The naming request: one line per group, its members' titles as the evidence.
 *
 * Titles are sent because that is the only thing that distinguishes "two suppliers" from "two articles",
 * and the urls are not, because the classifier has already done that work and repeating it invites the model
 * to redo it differently.
 */
export const buildNamingPrompt = (proposal: OrganizeProposal): { system: string; prompt: string } => ({
  system: [
    'You name groups of browser tabs for the person who has them open.',
    'You do not choose which tabs go together - that is already decided. Name each group.',
    'A name is at most 12 characters, in the language of the tab titles, and describes the work, not the site.',
    `Answer with one line per group and nothing else: <${GROUP_NAME_MAX > 0 ? 'name' : 'name'}> :: <purpose>`
  ].join(' '),
  prompt: proposal.groups
    .map((group) => `${group.purpose}: ${group.tabIds.length} tab(s)`)
    .join('\n') + '\n\nTabs by purpose:\n' + proposal.groups
      .map((group) => `${group.purpose}: ${group.tabIds.join(', ')}`)
      .join('\n')
})

const nameOf = (raw: string): string => {
  const trimmed = raw.trim().replace(/^[-*\d.\s]+/, '').replace(/[:：]+$/, '').trim()
  return (trimmed === '' ? UNNAMED_GROUP : trimmed).slice(0, GROUP_NAME_MAX)
}

/**
 * Reads the model's names back onto the groups it was given.
 *
 * Membership is never taken from the reply: a line naming a purpose that was not offered is ignored, and a
 * purpose that was offered but not named keeps the classifier's label. That is what makes a bad reply
 * cosmetic instead of structural - the worst case is a proposal with the names it already had.
 */
export const parseNamingReply = (
  reply: string,
  proposal: OrganizeProposal
): { proposal: OrganizeProposal; named: boolean } => {
  const byPurpose = new Map(proposal.groups.map((group) => [group.purpose as string, group.name]))
  let named = 0
  for (const line of reply.split(/\r?\n/)) {
    const separator = line.indexOf('::')
    if (separator < 0) continue
    const name = nameOf(line.slice(0, separator))
    const purpose = line.slice(separator + 2).trim().toLowerCase().replace(/[^a-z]/g, '')
    if (!byPurpose.has(purpose)) continue
    byPurpose.set(purpose, name)
    named += 1
  }
  return {
    proposal: {
      ...proposal,
      groups: proposal.groups.map((group) => ({ ...group, name: byPurpose.get(group.purpose) ?? group.name }))
    },
    named: named > 0
  }
}

/** What an apply actually did, as the page is told it. */
export interface AppliedGroups {
  readonly groups: ReadonlyArray<{ readonly id: string; readonly name: string; readonly tabs: number }>
  readonly assigned: number
}

/** The answer to "apply": either what changed, or the reason nothing did. */
export type OrganizeApplied =
  | { readonly ok: true; readonly applied: AppliedGroups }
  | { readonly ok: false; readonly reason: string }

/** One line the panel can show: name, then how many tabs. */
export const describeProposal = (proposal: OrganizeProposal): string =>
  proposal.groups.map((group) => `${group.name} (${group.tabIds.length})`).join(' · ')

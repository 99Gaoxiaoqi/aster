/**
 * The wire shape of "write this offer into a skill".
 *
 * Shared because three processes touch it: the renderer asks, main forwards to the agent and records the
 * acceptance, and the agent answers. The outcome is a small union on purpose - `notOne` is a decision the
 * writer really makes (the repeated asks are not one task), and it has to be distinguishable from a
 * failure so the interface can say "nothing was written" instead of "it broke".
 */
import type { SkillSchedule } from './skill-file'
import type { SkillSuggestionsView } from './skill-suggestions'
import type { SkillInputSpec } from './skill-file'
/**
 * One row of the Skills page, as the list reports it.
 *
 * It lives here rather than in ipc.ts because the offer types already describe what a skill looks
 * like: keeping the row next to them means one file answers what a skill's shape is, and ipc.ts only
 * re-exports it. The two files used to import each other for exactly this type.
 */
export interface SkillListRow {
  name: string
  file: string
  updatedAt: number
  description: string
  version: string
  sites: string[]
  inputs: SkillInputSpec[]
  icon?: string
}
import type { AgentState } from './types'

export interface SkillOfferRequest {
  /** The offer's id, so main can mark it accepted once a skill exists. */
  offerId: string
  /** The request in the person's own words. */
  text: string
  site?: string
  /** How many times it was seen. */
  count: number
  /** Chats where it was asked, newest first; the writer reads them as evidence. */
  chats: string[]
  schedule?: SkillSchedule
}

export type OfferedSkill =
  | { outcome: 'saved'; name: string; description: string; sites: string[] }
  | { outcome: 'notOne' }
  /**
   * The writer was still thinking when its deadline passed. Not a failure: nothing was written and
   * nothing was thrown, so the offer is still there to try again - `seconds` is what the card quotes,
   * because "it took too long" without a number is a shrug.
   */
  | { outcome: 'timedOut'; seconds: number }
  /**
   * The writer answered, and the answer was not a skill. Distinct from a transport failure on purpose:
   * "the gateway never answered" is worth retrying as-is, while this one means the model read the same
   * evidence and produced something unusable - the same press may or may not help, but it is not the
   * same news, and one sentence for both would hide which one happened.
   */
  | { outcome: 'badOutput' }

/** What the renderer receives: the writer's answer, and the ledger as it stands afterwards. */
export type SkillOfferResult = OfferedSkill & { view: SkillSuggestionsView }

export type SaveOutcome =
  | { kind: 'saved'; name: string }
  /** The writer asked its one question; the card is in the chat and takes the answer. */
  | { kind: 'question' }
  /** Nothing usable came back: the write failed or the model returned nothing. */
  | { kind: 'nothing' }

/** The saved skill's folder, a pending question, or nothing, from the writer's last message. */
export const saveOutcome = (state: AgentState | null): SaveOutcome => {
  const last = state?.messages.at(-1)
  if (last?.kind === 'skill-question') return { kind: 'question' }
  if (last?.kind !== 'skill-saved') return { kind: 'nothing' }
  const result = last.result
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return { kind: 'nothing' }
  if (!('name' in result) || typeof result.name !== 'string' || result.name === '') return { kind: 'nothing' }
  return { kind: 'saved', name: result.name }
}

/** A skill whose fields are all optional can run now; one that asks for a value needs the card. */
export const needsRunCard = (row: Pick<SkillListRow, 'inputs'> | undefined): boolean =>
  row === undefined || (row.inputs ?? []).some((input) => input.required === true)

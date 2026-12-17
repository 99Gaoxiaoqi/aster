/**
 * When a skill write may start, and when its result may still be published.
 *
 * A skill write is a model turn, so it owns the one run the conversation can have: starting one
 * during a reply would stream two answers into one transcript, and a write that outlived Stop would
 * publish a card after the user asked it to end. Both rules were missing, and both are expressed
 * here so the test can drive them without Electron.
 */
import type { AgentRunStatus } from '../shared/types'

export const canStartSkillWrite = (status: AgentRunStatus): boolean =>
  status !== 'running' && status !== 'starting'

export type ExclusiveAction = 'skill-write' | 'skill-edit' | 'skill-undo' | 'switch-chat'

export interface ExclusivityState {
  /** A Stop is waiting for tool work: status is already idle, but the previous run still owns things. */
  stopping?: boolean
  /** Another non-run action (card edit, Undo, skill generation) is between its first and last await. */
  busy?: boolean
}

/**
 * The sentence a refused action shows, or null when it may proceed.
 *
 * Skill generation, card edits, Undo and opening another chat all mutate the same files/selection
 * that a running skill write owns. Each used to consult its own condition (or none), which is how an
 * edit could race the generator and how a chat switch could turn a running skill write into an idle
 * one and let a second write start. One gate, four call sites.
 *
 * `status` alone is not enough: during a send-now stop wait the run has already set `idle` while it
 * waits for tool work, and `busy` covers an edit/undo that is itself between awaits. Both keep the
 * gate closed even though the status word says idle.
 */
export const exclusiveWorkConflict = (
  status: AgentRunStatus,
  action: ExclusiveAction,
  state: ExclusivityState = {}
): string | null => {
  // Conversations have their own runtime since #236: a reply or a stop wait in one does not own another
  // chat's transcript. Only a non-run action that holds the gate (skill write/edit/undo) blocks a switch.
  if (action === 'switch-chat') return state.busy === true ? 'Stop the current run before switching chats.' : null
  if (!state.stopping && !state.busy && canStartSkillWrite(status)) return null
  if (action === 'skill-edit') return 'Stop the current reply before editing a skill.'
  if (action === 'skill-undo') return 'Stop the current reply before undoing a skill.'
  return 'Stop the current reply before writing a skill.'
}

/** A completion may write only while its token still owns the agent generation. */
export const skillWriteIsCurrent = (token: string, currentToken: string): boolean => token === currentToken

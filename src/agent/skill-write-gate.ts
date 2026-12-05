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

/** A completion may write only while its token still owns the agent generation. */
export const skillWriteIsCurrent = (token: string, currentToken: string): boolean => token === currentToken

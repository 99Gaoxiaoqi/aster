/**
 * The state fields that say *which* pair the conversation had, when it is not the one running.
 *
 * `selectionProvisional` alone is a boolean, and a boolean can only say "not what you asked for". The
 * card that added this began from a silence of exactly that shape: a conversation stored on Codex ran
 * on Claude Code, the panel said "本次用 Claude Code · 默认", and the only runner in the sentence was
 * the stand-in. The person reading it concluded the product's default engine was Claude Code.
 *
 * So the fact travels as a record - which runner, its name when the catalog still knows it, which model,
 * and which of three ways it could not run (see `fallbackReason`). This module only derives it from the
 * chat record; it stores nothing. The chat record is the single copy of the request, and a second copy
 * would be a second thing to keep in step with `rememberSelection`.
 *
 * Lives in its own file because `./index.ts` is on the gate's frozen list: a card adds a line there only
 * by giving one back, and "compute what to publish" is the part that can move out instead.
 */
import type { AgentState } from '../shared/types'
import { fallbackFromOf } from '../shared/engines'
import type { EngineInfo } from '../shared/engines'
import type { ChatRecord } from './chat-store'

/**
 * The record for the pair this chat asked for, or nothing when there is nothing to report.
 *
 * An empty `engineId` means the conversation never chose, and a pair that still resolves is not a
 * fallback at all: both answer with `{}` rather than a sentence about something that did not happen.
 * `providerModel` stands in for a chat record written before a model was stored, the same rule
 * `storedPair` uses, so the record names the model that would have run rather than an empty string.
 */
export const provisionalFrom = (
  catalog: readonly EngineInfo[],
  chat: ChatRecord | null,
  providerModel: string
): Partial<AgentState> => {
  const engineId = chat?.engineId ?? ''
  if (engineId === '') return {}
  // `||`, not `??`: an empty string means "this record never stored one", the same way `storedPair` reads it.
  const from = fallbackFromOf(catalog, { engineId, model: (chat?.model ?? '') || providerModel })
  return from === null ? {} : { fallbackFrom: from }
}

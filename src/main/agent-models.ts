/**
 * The models non-conversation work runs on.
 *
 * Three jobs can be pointed at an engine+model: a sub-agent, background work (activity notes, saving
 * a skill, site learning), and translation. Empty strings mean "follow the conversation", which is
 * the default and the value every existing install gets on upgrade - a new section must not change
 * what the app already does until someone chooses something in it.
 *
 * Only the pair is stored. Capabilities are read from the live engine catalog when the job runs, so a
 * model that disappears from settings cannot leave a stale declaration behind here.
 */
import type { AgentModelChoice, AgentModelsSettings } from '../shared/types'

export const DEFAULT_AGENT_MODEL_CHOICE: AgentModelChoice = { engineId: '', model: '' }

export const DEFAULT_AGENT_MODELS: AgentModelsSettings = {
  subagent: { ...DEFAULT_AGENT_MODEL_CHOICE },
  background: { ...DEFAULT_AGENT_MODEL_CHOICE },
  translate: { ...DEFAULT_AGENT_MODEL_CHOICE }
}

const MAX_ID_LENGTH = 200

const cleanChoice = (raw: unknown): AgentModelChoice => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_AGENT_MODEL_CHOICE }
  const source = raw as Record<string, unknown>
  const engineId = typeof source.engineId === 'string' ? source.engineId.trim().slice(0, MAX_ID_LENGTH) : ''
  const model = typeof source.model === 'string' ? source.model.trim().slice(0, MAX_ID_LENGTH) : ''
  // A half choice is not a choice: an engine with no model would run whatever that engine defaults to,
  // which is exactly the invisible behaviour this section exists to make explicit.
  if (engineId === '' || model === '') return { ...DEFAULT_AGENT_MODEL_CHOICE }
  return { engineId, model }
}

export const sanitizeAgentModels = (raw: unknown): AgentModelsSettings => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return structuredClone(DEFAULT_AGENT_MODELS)
  const source = raw as Record<string, unknown>
  return {
    subagent: cleanChoice(source.subagent),
    background: cleanChoice(source.background),
    translate: cleanChoice(source.translate)
  }
}

/** A choice that follows the conversation rather than naming its own runner. */
export const followsConversation = (choice: AgentModelChoice): boolean =>
  choice.engineId === '' || choice.model === ''

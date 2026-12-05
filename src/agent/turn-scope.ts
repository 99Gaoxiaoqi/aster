/**
 * The runner, model and conversation one turn was started on.
 *
 * `streamCompletion` reads the open selection, then awaits work (the skill catalog) before handing
 * the request to the engine. Meanwhile a discovery answer can replace `selection` globally. Reading
 * the global again after that await is how one request ended up asking the old engine with the new
 * model. The turn takes this snapshot once, at the start, and every later read comes from it.
 */
import type { EngineSelection } from '../shared/engines'

export interface TurnScope {
  engineId: string
  model: string
  /** Omitted when the conversation has no effort preference; the engine default applies. */
  effort?: string
  conversationId: string
}

export const turnScope = (selection: EngineSelection, conversationId: string): TurnScope => ({
  engineId: selection.engineId,
  model: selection.model,
  ...(selection.effort ? { effort: selection.effort } : {}),
  conversationId
})

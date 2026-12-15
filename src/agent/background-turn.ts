/**
 * One-off model turns that run beside the conversation.
 *
 * Activity notes, the selection card and tab organisation all ask a background model for text, but
 * none of them is a reply: the turn has no transcript entry, no Stop ownership and no conversation
 * session to resume. This module owns that shared shape; callers choose the prompt, effort and answer
 * handling explicitly.
 */
import type { AgentModelsSettings, ProviderConfig } from '../shared/types'
import type { EngineInfo, EngineSelection } from '../shared/engines'
import { modelInfoOf, resolveJobSelection } from '../shared/engines'
import { negotiateEffort } from '../shared/effort'
import type { SelectionTaskRequest } from '../shared/selection-card'
import { resolveContextBudgetChars } from './context-budget'
import type { AgentEngine } from './engines/contract'
import { forgetCliSession } from './engines/cli'
import { selectionTaskPrompt } from './selection-task'

/** The session fields these turns read. They never write session state. */
export interface BackgroundTurnSession {
  readonly selection: EngineSelection | null
  readonly engineCatalog: readonly EngineInfo[]
  readonly engines: ReadonlyMap<string, AgentEngine>
}

/** Index-owned settings the turns need without importing the entry point back. */
export interface BackgroundTurnSettings {
  readonly provider: ProviderConfig | null
  readonly models: AgentModelsSettings | null
}

export interface BackgroundTurnResult {
  text: string
  model: string
}

const contextBudgetTokens = 60_000
const contextBudgetChars = resolveContextBudgetChars(Number(process.env.ASTER_CONTEXT_BUDGET_CHARS))

export function createBackgroundTurns(
  session: BackgroundTurnSession,
  settings: () => BackgroundTurnSettings
) {
  /**
   * One background turn for Activity's notes.
   *
   * It uses Settings › Agent › Models' background choice (following the conversation
   * when empty or stale), runs on the lowest effort the model declares, and starts
   * a fresh conversation id so a CLI runner cannot answer from an unrelated session.
   * It is deliberately outside the conversation's run state: Activity's summary is
   * not a reply, must not appear in the transcript, and must not stop the chat.
   */
  async function activityInterpret(input: {
    system: string
    prompt: string
    maxTokens: number
  }): Promise<{ text: string; model: string }> {
    const current = settings()
    if (!current.provider || !session.selection) throw new Error('Configure a model provider first.')
    const job = resolveJobSelection(
      session.engineCatalog,
      session.selection,
      current.models?.background ?? { engineId: '', model: '' }
    )
    if (!job) throw new Error('The selected engine is not available.')
    const engine = session.engines.get(job.engineId)
    if (!engine) throw new Error('The selected engine is not available.')
    const modelInfo = modelInfoOf(session.engineCatalog, job)
    // "minimal" is a request for the lowest level this model offers, not a promise it has that
    // level: negotiation picks the lowest supported one when the ladder starts higher.
    const decision = negotiateEffort('minimal', modelInfo?.effortLevels ?? [])
    const conversationId = `activity-${crypto.randomUUID()}`
    forgetCliSession(job.engineId, conversationId)
    try {
      const result = await engine.completeTurn({
        history: [{ role: 'user', content: input.prompt }],
        systemPrompt: input.system,
        tools: [],
        model: job.model,
        conversationId,
        effort: decision.effort,
        budgetTokens: contextBudgetTokens,
        budgetChars: contextBudgetChars,
        signal: new AbortController().signal,
        onText: () => undefined
      })
      if (result.content.trim() === '') throw new Error('The model returned no answer.')
      return { text: result.content, model: job.model }
    } finally {
      forgetCliSession(job.engineId, conversationId)
    }
  }

  /**
   * One background turn for "organise my tabs".
   *
   * The same machinery as Activity's notes and the selection card: the background model from Settings, the
   * lowest effort the model offers, and a fresh conversation id so a CLI runner cannot answer from an
   * unrelated session. The reply is text on purpose - the grouping is parsed and validated on the main side
   * (`main/tab-organizer.ts`), which is the only place that knows what a tab is.
   */
  async function organizeTabs(input: { system: string; prompt: string }): Promise<{ text: string; model: string }> {
    const current = settings()
    if (!current.provider || !session.selection) throw new Error('Configure a model provider first.')
    const job = resolveJobSelection(
      session.engineCatalog,
      session.selection,
      current.models?.background ?? { engineId: '', model: '' }
    )
    if (!job) throw new Error('The selected engine is not available.')
    const engine = session.engines.get(job.engineId)
    if (!engine) throw new Error('The selected engine is not available.')
    const modelInfo = modelInfoOf(session.engineCatalog, job)
    const decision = negotiateEffort('minimal', modelInfo?.effortLevels ?? [])
    const conversationId = `organize-${crypto.randomUUID()}`
    forgetCliSession(job.engineId, conversationId)
    try {
      const result = await engine.completeTurn({
        history: [{ role: 'user', content: input.prompt }],
        systemPrompt: input.system,
        tools: [],
        model: job.model,
        conversationId,
        effort: decision.effort,
        budgetTokens: contextBudgetTokens,
        budgetChars: contextBudgetChars,
        signal: new AbortController().signal,
        onText: () => undefined
      })
      return { text: result.content, model: job.model }
    } finally {
      forgetCliSession(job.engineId, conversationId)
    }
  }

  /**
   * One background turn for the selection card.
   *
   * Uses Settings › Agent › Models' background choice, runs on the lowest effort the model declares,
   * and starts a fresh conversation id so a CLI runner cannot answer from an unrelated session. It is
   * outside the conversation's run state: the card is not a reply, does not enter the transcript, and
   * does not stop the chat.
   */
  async function selectionTurn(request: SelectionTaskRequest): Promise<{ text: string; model: string }> {
    const current = settings()
    if (!current.provider || !session.selection) throw new Error('Configure a model provider first.')
    const job = resolveJobSelection(
      session.engineCatalog,
      session.selection,
      current.models?.background ?? { engineId: '', model: '' }
    )
    if (!job) throw new Error('The selected engine is not available.')
    const engine = session.engines.get(job.engineId)
    if (!engine) throw new Error('The selected engine is not available.')
    const modelInfo = modelInfoOf(session.engineCatalog, job)
    const decision = negotiateEffort('low', modelInfo?.effortLevels ?? [])
    const prompt = selectionTaskPrompt(request)
    const conversationId = `selection-${crypto.randomUUID()}`
    forgetCliSession(job.engineId, conversationId)
    try {
      const result = await engine.completeTurn({
        history: [{ role: 'user', content: prompt.prompt }],
        systemPrompt: prompt.system,
        tools: [],
        model: job.model,
        conversationId,
        effort: decision.effort,
        budgetTokens: contextBudgetTokens,
        budgetChars: contextBudgetChars,
        signal: new AbortController().signal,
        onText: () => undefined
      })
      if (result.content.trim() === '') throw new Error('The model returned no answer.')
      return { text: result.content.trim(), model: job.model }
    } finally {
      forgetCliSession(job.engineId, conversationId)
    }
  }

  return { activityInterpret, organizeTabs, selectionTurn }
}

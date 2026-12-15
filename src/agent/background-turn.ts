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

type EmptyAnswer = 'throw' | 'return'

interface RunBackgroundTurnInput {
  system: string
  prompt: string
  effort: 'minimal' | 'low'
  conversationPrefix: string
  trim: boolean
  emptyAnswer: EmptyAnswer
}

export function createBackgroundTurns(
  session: BackgroundTurnSession,
  settings: () => BackgroundTurnSettings
) {
  const runBackgroundTurn = async (input: RunBackgroundTurnInput): Promise<BackgroundTurnResult> => {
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
    const decision = negotiateEffort(input.effort, modelInfo?.effortLevels ?? [])
    const conversationId = `${input.conversationPrefix}-${crypto.randomUUID()}`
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
      if (input.emptyAnswer === 'throw' && result.content.trim() === '') {
        throw new Error('The model returned no answer.')
      }
      return { text: input.trim ? result.content.trim() : result.content, model: job.model }
    } finally {
      forgetCliSession(job.engineId, conversationId)
    }
  }

  // These wrappers keep the three callers' differences visible at their call site rather than hiding
  // them behind a kind switch inside the shared turn.
  const activityInterpret = (input: { system: string; prompt: string; maxTokens: number }): Promise<BackgroundTurnResult> =>
    runBackgroundTurn({
      system: input.system,
      prompt: input.prompt,
      effort: 'minimal',
      conversationPrefix: 'activity',
      trim: false,
      emptyAnswer: 'throw'
    })

  const organizeTabs = (input: { system: string; prompt: string }): Promise<BackgroundTurnResult> =>
    runBackgroundTurn({
      system: input.system,
      prompt: input.prompt,
      effort: 'minimal',
      conversationPrefix: 'organize',
      trim: false,
      emptyAnswer: 'return'
    })

  const selectionTurn = (request: SelectionTaskRequest): Promise<BackgroundTurnResult> => {
    const prompt = selectionTaskPrompt(request)
    return runBackgroundTurn({
      system: prompt.system,
      prompt: prompt.prompt,
      effort: 'low',
      conversationPrefix: 'selection',
      trim: true,
      emptyAnswer: 'throw'
    })
  }

  return { activityInterpret, organizeTabs, selectionTurn }
}

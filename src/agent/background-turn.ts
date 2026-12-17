/**
 * One-off model turns that run beside the conversation.
 *
 * Activity notes, the selection card, tab organisation, the skill writer and the offer writer all ask a
 * background model for text, but none of them is a reply: the turn has no transcript entry, no Stop
 * ownership and no conversation session to resume. This module owns that shared shape; callers choose
 * the prompt, effort and answer handling explicitly.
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
import { withTimeout } from './with-timeout'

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

/**
 * How long one offer writer may stay "writing".
 *
 * The round that worked took about 8s; the one that hung was a gateway 503 ("No available accounts")
 * that came back after 90s+, so the failure was real but the wait was not readable - the card, its
 * disabled button and its silence were indistinguishable from a writer at work.
 *
 * 60s is past every round we have seen succeed and well short of that. On expiry the request is aborted
 * (it stops spending tokens) and the card is told to try again in a moment: a slow gateway usually
 * answers the second time, it just answers slowly.
 */
const OFFER_WRITE_TIMEOUT_MS = 60_000

const SKILL_WRITE_SYSTEM =
  'You write concise, concrete operating instructions from conversations. Answer with JSON and nothing else.'

const OFFER_SYSTEM =
  'You write one short, concrete skill for a browser agent, from a request someone has made more than once. Answer with JSON only.'

type EmptyAnswer = 'throw' | 'return'

/** 'selected' is the effort stored on the conversation's selection; the two named levels override it. */
type RequestedEffort = 'minimal' | 'low' | 'selected'

/** A fresh id per turn, or one the caller owns so a stop can put it down. */
type ConversationSlot = { prefix: string } | { id: string }

interface RunBackgroundTurnInput {
  system: string
  prompt: string
  effort: RequestedEffort
  conversation: ConversationSlot
  trim: boolean
  emptyAnswer: EmptyAnswer
  /**
   * Whether the request carries the character budget as well as the token one. Defaults to true; the offer
   * writer never sent one and keeps that exactly, so this move changes no request shape.
   */
  charBudget?: boolean
  /** The caller's stop, forwarded to the request; bounded turns also abort it from their deadline. */
  signal?: AbortSignal
  timeout?: { milliseconds: number; message: string }
}

/** The first JSON object in a model answer. Models like to fence it, so fences are skipped rather than refused. */
const firstJsonObject = (text: string): unknown => {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

const skillWriterPrompt = (input: { conversation: string; existing: string; answer: string | undefined }): string =>
  [
    'You turn a finished conversation into one reusable skill. The skill is a Markdown instruction',
    'that a future run can follow without this conversation.',
    '',
    'Write it for the whole conversation, not the last message: the goal, what a good result looks',
    'like, the traps that were hit, what actually worked, and every requirement and correction the',
    'user gave along the way.',
    '',
    'If one ambiguity only the user can settle remains (what changes each run, or how broad the skill',
    'should be), ask ONE question instead of writing the skill. Attach the answer you would suggest.',
    '',
    'If an existing skill below already covers this task, update that one: put its exact name in',
    '"replaces". Otherwise "replaces" is empty.',
    '',
    `Existing skills:\n${input.existing === '' ? '(none)' : input.existing}`,
    '',
    input.answer === undefined ? '' : `The user answered the earlier question: ${input.answer}`,
    '',
    'Answer as JSON only, in one of these two shapes:',
    '{"question":{"text":"…","suggested":"…"}}',
    '{"skill":{"name":"…","description":"…","sites":["host"],"instructions":"# …","replaces":"","explanation":"…"}}',
    '',
    'The instructions must be the complete SKILL.md body: steps, checks and the result to aim for.',
    '',
    `Conversation:\n${input.conversation}`
  ]
    .filter((line) => line !== '')
    .join('\n')

export function createBackgroundTurns(
  session: BackgroundTurnSession,
  settings: () => BackgroundTurnSettings
) {
  const runBackgroundTurn = async (
    input: RunBackgroundTurnInput,
    view: BackgroundTurnSession = session
  ): Promise<BackgroundTurnResult> => {
    const current = settings()
    if (!current.provider || !view.selection) throw new Error('Configure a model provider first.')
    const job = resolveJobSelection(
      view.engineCatalog,
      view.selection,
      current.models?.background ?? { engineId: '', model: '' }
    )
    if (!job) throw new Error('The selected engine is not available.')
    const engine = view.engines.get(job.engineId)
    if (!engine) throw new Error('The selected engine is not available.')
    const modelInfo = modelInfoOf(view.engineCatalog, job)
    const requested = input.effort === 'selected' ? job.effort : input.effort
    const decision = negotiateEffort(requested, modelInfo?.effortLevels ?? [])
    const conversationId =
      'id' in input.conversation
        ? input.conversation.id
        : `${input.conversation.prefix}-${crypto.randomUUID()}`
    // One signal for the request: it follows the caller's stop, and a bounded turn's deadline aborts it too.
    const controller = new AbortController()
    const followCaller = (): void => controller.abort()
    if (input.signal?.aborted === true) controller.abort()
    else input.signal?.addEventListener('abort', followCaller, { once: true })
    forgetCliSession(job.engineId, conversationId)
    try {
      const turn = engine.completeTurn({
        history: [{ role: 'user', content: input.prompt }],
        systemPrompt: input.system,
        tools: [],
        model: job.model,
        conversationId,
        effort: decision.effort,
        budgetTokens: contextBudgetTokens,
        ...(input.charBudget === false ? {} : { budgetChars: contextBudgetChars }),
        signal: controller.signal,
        onText: () => undefined
      })
      const result =
        input.timeout === undefined
          ? await turn
          : await withTimeout(turn, input.timeout.milliseconds, input.timeout.message, () => controller.abort())
      if (input.emptyAnswer === 'throw' && result.content.trim() === '') {
        throw new Error('The model returned no answer.')
      }
      return { text: input.trim ? result.content.trim() : result.content, model: job.model }
    } finally {
      input.signal?.removeEventListener('abort', followCaller)
      forgetCliSession(job.engineId, conversationId)
    }
  }

  // These wrappers keep the callers' differences visible at their call site rather than hiding them
  // behind a kind switch inside the shared turn.
  const activityInterpret = (
    input: { system: string; prompt: string; maxTokens: number },
    view: BackgroundTurnSession = session
  ): Promise<BackgroundTurnResult> =>
    runBackgroundTurn({
      system: input.system,
      prompt: input.prompt,
      effort: 'minimal',
      conversation: { prefix: 'activity' },
      trim: false,
      emptyAnswer: 'throw'
    }, view)

  const organizeTabs = (input: { system: string; prompt: string }): Promise<BackgroundTurnResult> =>
    runBackgroundTurn({
      system: input.system,
      prompt: input.prompt,
      effort: 'minimal',
      conversation: { prefix: 'organize' },
      trim: false,
      emptyAnswer: 'return'
    })

  const selectionTurn = (request: SelectionTaskRequest): Promise<BackgroundTurnResult> => {
    const prompt = selectionTaskPrompt(request)
    return runBackgroundTurn({
      system: prompt.system,
      prompt: prompt.prompt,
      effort: 'low',
      conversation: { prefix: 'selection' },
      trim: true,
      emptyAnswer: 'throw'
    })
  }

  /**
   * Asks the model for one skill, or one question.
   *
   * One question is a deliberate limit, not a display choice: a form of three blanks gets filled with
   * guesses, while one question with the assistant's own suggested answer can be accepted with one click.
   */
  const skillWriter = async (input: {
    conversation: string
    existing: string
    conversationId: string
    signal: AbortSignal
    answer: string | undefined
  }): Promise<unknown> => {
    const result = await runBackgroundTurn({
      system: SKILL_WRITE_SYSTEM,
      prompt: skillWriterPrompt({ conversation: input.conversation, existing: input.existing, answer: input.answer }),
      // The skill writer runs as the conversation's configured background job, matching the settings the
      // person chose for model work beside the chat.
      effort: 'selected',
      conversation: { id: input.conversationId },
      trim: false,
      // The answer is parsed, not displayed: an empty or fenced reply is a shape the caller reports.
      emptyAnswer: 'return',
      signal: input.signal
    })
    // The background job always starts fresh: its first user message is the whole conversation, and a
    // resumed session would answer from a context this request never described. Forgetting it here and
    // in `finally` also gives the session a deletion path in the first place - it used to live until
    // the process exited.
    return firstJsonObject(result.text)
  }

  /** One background turn on the background model, the runner Settings › Agent › Models points at. */
  const offerWriter = async (prompt: string): Promise<unknown> => {
    const result = await runBackgroundTurn({
      system: OFFER_SYSTEM,
      prompt,
      effort: 'minimal',
      conversation: { prefix: 'offer' },
      trim: false,
      emptyAnswer: 'return',
      charBudget: false,
      timeout: {
        milliseconds: OFFER_WRITE_TIMEOUT_MS,
        message: `The skill writer did not answer within ${OFFER_WRITE_TIMEOUT_MS / 1000}s.`
      }
    })
    return firstJsonObject(result.text)
  }

  return { activityInterpret, organizeTabs, selectionTurn, skillWriter, offerWriter }
}

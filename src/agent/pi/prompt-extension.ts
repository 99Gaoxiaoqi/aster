/**
 * The two inline extension hooks the session needs:
 *
 *   - `before_agent_start`: rebuild the system prompt each round (skills catalog included), just
 *     like `streamCompletion()` does today.
 *   - `context`: enforce Aster's existing 40k-char / 60k-token budget on the messages pi is about to
 *     send, before pi's own threshold compaction ever has to run. The session file is untouched;
 *     only this request's copy is trimmed, preserving system messages, the newest user message and
 *     assistant toolCall/toolResult pairs.
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  MAX_STRUCTURED_RESULT_CHARS,
  MAX_TOOL_RESULT_CHARS,
  estimateTokens,
  structureCut
} from '../context-budget'

export interface AsterPromptOptions {
  systemPrompt: () => string | Promise<string>
  contextBudget?: {
    tokens: number
    chars: number
  }
}

export interface PiMessageLike {
  role: string
  content?: unknown
}

const textOfContent = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (typeof block !== 'object' || block === null) return ''
      const record = block as Record<string, unknown>
      return record.type === 'text' && typeof record.text === 'string' ? record.text : ''
    })
    .join('')
}

/** Characters a message contributes to the request: text, tool-call arguments and JSON envelope. */
const messageChars = (message: PiMessageLike): number => {
  const contentChars = textOfContent(message.content).length
  let extra = 0
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (typeof block !== 'object' || block === null) continue
      const record = block as Record<string, unknown>
      if (record.type === 'toolCall' && record.arguments !== undefined) {
        extra += JSON.stringify(record.arguments)?.length ?? 0
      }
    }
  }
  return contentChars + extra + message.role.length + 16
}

const messagesChars = (messages: readonly PiMessageLike[]): number =>
  messages.reduce((sum, message) => sum + messageChars(message), 0)

const messagesTokens = (messages: readonly PiMessageLike[]): number =>
  messages.reduce((sum, message) => sum + estimateTokens(JSON.stringify(message)), 0)

const toolPlaceholder = (originalChars: number): string =>
  '[tool result omitted to save context: was ' + originalChars + ' characters]'

const replaceContent = <T extends PiMessageLike>(message: T, content: unknown): T =>
  ({ ...message, content }) as T

const truncateText = (text: string, ceiling: number): { text: string; changed: boolean } => {
  if (text.length <= ceiling) return { text, changed: false }
  const structured = structureCut(text, ceiling)
  if (structured !== null) return { text: structured.content, changed: true }
  return { text: text.slice(0, ceiling), changed: true }
}

const truncateToolResult = <T extends PiMessageLike>(message: T, ceiling: number): T => {
  const content = message.content
  if (typeof content === 'string') {
    const cut = truncateText(content, ceiling)
    return cut.changed ? replaceContent(message, cut.text) : message
  }
  if (!Array.isArray(content)) return message
  let changed = false
  const next = content.map((block) => {
    if (typeof block !== 'object' || block === null) return block
    const record = block as Record<string, unknown>
    if (record.type !== 'text' || typeof record.text !== 'string') return block
    const cut = truncateText(record.text, ceiling)
    if (!cut.changed) return block
    changed = true
    return { ...record, text: cut.text }
  })
  return changed ? replaceContent(message, next) : message
}

const withinBudget = (messages: readonly PiMessageLike[], tokens: number, chars: number): boolean =>
  messagesTokens(messages) <= tokens && messagesChars(messages) <= chars

/**
 * Trim one request's messages to the token and character budgets.
 *
 * Order mirrors `fitToBudget`: (1) older tool results become a one-line placeholder, (2) live tool
 * results are capped, (3) whole oldest turns are dropped - never half a turn, so a toolCall never
 * loses its toolResult - (4) if the newest turn alone is still over, its other tool results are cut
 * further. System messages and the newest user message are never removed.
 */
export const fitPiContext = <T extends PiMessageLike>(
  messages: readonly T[],
  budgetTokens: number,
  budgetChars: number
): T[] => {
  if (messages.length === 0 || withinBudget(messages, budgetTokens, budgetChars)) return [...messages]

  let working: T[] = messages.map((message) => ({ ...message }) as unknown as T)
  const lastUserIndex = (): number => {
    for (let index = working.length - 1; index >= 0; index -= 1) {
      if (working[index]?.role === 'user') return index
    }
    return -1
  }
  const newestUser = lastUserIndex()

  // 1. Older tool results become a placeholder.
  working = working.map((message, index) => {
    if (message.role !== 'toolResult' || index > newestUser) return message
    const original = textOfContent(message.content)
    if (original.length <= MAX_TOOL_RESULT_CHARS) return message
    return replaceContent(message, toolPlaceholder(original.length))
  })
  if (withinBudget(working, budgetTokens, budgetChars)) return working

  // 2. Live tool results get their per-result ceiling (structured results keep their shape).
  working = working.map((message, index) => {
    if (message.role !== 'toolResult' || index < newestUser) return message
    const text = textOfContent(message.content)
    const ceiling = text.trimStart().startsWith('{') ? MAX_STRUCTURED_RESULT_CHARS : MAX_TOOL_RESULT_CHARS
    return truncateToolResult(message, ceiling)
  })
  if (withinBudget(working, budgetTokens, budgetChars)) return working

  // 3. Drop whole oldest turns before the newest user message, keeping any leading system
  // messages and never splitting a turn (a toolResult always travels with its toolCall).
  while (!withinBudget(working, budgetTokens, budgetChars)) {
    const currentLastUser = lastUserIndex()
    if (currentLastUser <= 0) break
    const firstUser = working.findIndex((message) => message.role === 'user')
    if (firstUser < 0 || firstUser >= currentLastUser) break
    let nextUser = firstUser + 1
    while (nextUser < working.length && working[nextUser]?.role !== 'user') nextUser += 1
    if (nextUser >= working.length) break
    working = [...working.slice(0, firstUser), ...working.slice(nextUser)]
  }
  if (withinBudget(working, budgetTokens, budgetChars)) return working

  // 4. Still over: compress the newest turn's other tool results, keeping the newest user message.
  const currentLastUser = lastUserIndex()
  if (currentLastUser >= 0) {
    working = working.map((message, index) => {
      if (message.role !== 'toolResult' || index < currentLastUser) return message
      return truncateToolResult(message, MAX_TOOL_RESULT_CHARS)
    })
  }
  return working
}

/** Inline extension: dynamic system prompt + request-only context budget. */
export const createAsterPromptExtension = (options: AsterPromptOptions): {
  name: string
  factory: (pi: ExtensionAPI) => void
} => ({
  name: 'aster-prompt',
  factory: (pi) => {
    pi.on('before_agent_start', async () => ({ systemPrompt: await options.systemPrompt() }))
    if (options.contextBudget !== undefined) {
      const budget = options.contextBudget
      pi.on('context', async (event) => ({
        messages: fitPiContext(event.messages, budget.tokens, budget.chars) as unknown as typeof event.messages
      }))
    }
  }
})

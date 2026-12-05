/**
 * The conversation a skill writer reads.
 *
 * It cannot receive the whole thing indefinitely: a long conversation is more text than the job is
 * worth, and a request that grows without bound eventually fails. The old cut kept the first 16,000
 * characters, which is the wrong end - the requirement and the corrections the user made live at the
 * end, so a long conversation was summarized from its introductions and none of its conclusions.
 * Head and tail are both kept, with the omission spelled out so the writer knows what it did not see.
 */
import type { AgentMessage } from '../shared/types'

export const SKILL_CONTEXT_HEAD = 9_000
export const SKILL_CONTEXT_TAIL = 7_000

/** The text, with its middle omitted when it is over the limit: `head` from the start, `tail` from the end. */
export const clipMiddle = (
  text: string,
  head: number = SKILL_CONTEXT_HEAD,
  tail: number = SKILL_CONTEXT_TAIL
): string => {
  if (text.length <= head + tail) return text
  const omitted = text.length - head - tail
  return `${text.slice(0, head)}\n…（中间省略 ${omitted} 字符）\n${text.slice(text.length - tail)}`
}

/** The conversation as prose for the skill writer: goals, corrections and what the person accepted. */
export const conversationForSkill = (messages: readonly AgentMessage[]): string => {
  const lines: string[] = []
  for (const message of messages) {
    if (message.kind !== undefined) continue
    if (message.role === 'user') {
      lines.push(`USER: ${message.text}`)
      if (message.references !== undefined && message.references.length > 0) {
        lines.push(`  (pages: ${message.references.map((reference) => reference.url).join(', ')})`)
      }
    } else if (message.role === 'assistant' && message.text.trim() !== '') {
      lines.push(`ASSISTANT: ${message.text}`)
    }
  }
  return clipMiddle(lines.join('\n'))
}

import type { AgentSession, SessionManager } from '@earendil-works/pi-coding-agent'
import type { AgentImage, AgentMessage, PromptRequest } from '../../shared/types'
import { projectPiChatEntries } from '../../shared/pi-chat-projection'

type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textFromContent = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is JsonRecord => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
}

const imagesFromContent = (content: unknown): AgentImage[] => {
  if (!Array.isArray(content)) return []
  return content
    .filter(
      (block): block is JsonRecord & { data: string; mimeType: string } =>
        isRecord(block) && block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string'
    )
    .map((block) => ({ mediaType: block.mimeType, data: block.data }))
}

export interface RetryTurnPlan {
  /** The display request; it is sent with the original wire text so no fact is lost. */
  request: PromptRequest
  /** Exact prompt text from the abandoned branch; session.prompt receives this unchanged. */
  wireText: string
  /** Rows on the active branch after moving the leaf to just before the last user prompt. */
  rows: AgentMessage[]
}

/**
 * Move the conversation back to just before its last user prompt and return the words needed to
 * run that turn again. The failed reply and its metadata stay on an abandoned branch; the active
 * branch has no user row at this point, so the retry appends exactly one visible user message.
 */
export const prepareRetryTurn = async (
  session: AgentSession,
  manager: SessionManager,
  chatId: string,
  currentRows: readonly AgentMessage[]
): Promise<RetryTurnPlan | null> => {
  const branch = manager.getBranch() as unknown as JsonRecord[]
  let lastUser: JsonRecord | undefined
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index]!
    if (entry.type !== 'message' || !isRecord(entry.message) || entry.message.role !== 'user') continue
    lastUser = entry
    break
  }
  if (lastUser === undefined || typeof lastUser.id !== 'string') return null
  const message = lastUser.message as JsonRecord
  const wireText = textFromContent(message.content)
  const rawImages = imagesFromContent(message.content)
  const header = manager.getHeader() as unknown
  const before = projectPiChatEntries(manager.getEntries(), {
    ...(header === null ? {} : { header: header as never }),
    ...(manager.getLeafId() === null ? {} : { leafId: manager.getLeafId() as string }),
    chatId
  })
  const display =
    [...currentRows].reverse().find((row) => row.role === 'user' && row.kind === undefined) ??
    [...before.messages].reverse().find((row) => row.role === 'user' && row.kind === undefined)
  const activeTabMatch = /<active-tab id="(\d+)" \/>/.exec(wireText)
  const request: PromptRequest = {
    text: display?.text ?? wireText,
    ...(activeTabMatch === null ? {} : { activeTabId: Number(activeTabMatch[1]) }),
    ...(rawImages.length > 0 ? { images: rawImages } : {}),
    ...(display?.references !== undefined && display.references.length > 0 ? { references: display.references } : {}),
    ...(display?.skill !== undefined ? { skill: display.skill } : {}),
    ...(display?.site !== undefined ? { site: display.site } : {})
  }
  const result = await session.navigateTree(lastUser.id)
  if (result.cancelled) return null
  const projection = projectPiChatEntries(manager.getEntries(), {
    ...(header === null ? {} : { header: header as never }),
    ...(manager.getLeafId() === null ? {} : { leafId: manager.getLeafId() as string }),
    chatId
  })
  return { request, wireText, rows: projection.messages }
}

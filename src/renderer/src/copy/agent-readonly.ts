/**
 * The words for a legacy chat that could not be migrated: visible, readable, and read-only.
 *
 * In `copy/` rather than `messages.ts` for the reason the other domain copy files give: that table is
 * frozen at its ceiling. The read-only fact arrives as a boolean on `AgentState` and `ChatSummary`; the
 * panel and the conversation list only need these three strings.
 */
import type { CopyLanguage } from './engine-status'

const notice: Record<CopyLanguage, string> = {
  'zh-CN': '这个旧会话未能迁移，现在是只读的：可以查看，不能继续对话或修改。',
  en: 'This old conversation could not be migrated. It is read-only: you can view it, but not continue or change it.'
}

const placeholder: Record<CopyLanguage, string> = {
  'zh-CN': '只读会话，不能继续对话',
  en: 'Read-only conversation'
}

const tag: Record<CopyLanguage, string> = {
  'zh-CN': '只读',
  en: 'Read-only'
}

/** One line above the composer on a read-only chat. */
export const readOnlyNotice = (language: CopyLanguage = 'zh-CN'): string => notice[language]

/** The disabled composer's placeholder: the notice above it carries the explanation. */
export const readOnlyPlaceholder = (language: CopyLanguage = 'zh-CN'): string => placeholder[language]

/** The short marker beside a read-only row in the conversation list. */
export const readOnlyTag = (language: CopyLanguage = 'zh-CN'): string => tag[language]

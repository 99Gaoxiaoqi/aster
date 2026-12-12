/**
 * What the import preview says about one profile - three facts, not one word.
 *
 * The panel used to answer all three with "没有可导入的内容":
 *
 *   empty        the file is there and holds nothing to bring over
 *   unreadable   the file is there and could not be read (invalid JSON, no `roots`)
 *   counted      there are items to bring over
 *
 * Noel found it with seven deliberately corrupt `Bookmarks` files: every row said "nothing to import",
 * and the reason ("the file is not valid JSON") was collected in main and then dropped on the floor,
 * because the preview counted a length and never looked at the problems beside it.
 *
 * Lives in `copy/` for the reason that keeps recurring: `messages.ts` is at its ceiling, and the point of
 * this file is not a sentence but the *mapping* from data to sentence, which is what a test can hold.
 */
export type PreviewOutcome = 'empty' | 'unreadable' | 'counted'

/**
 * Which fact this profile's preview is.
 *
 * Problems win: a row that has something to report must never also claim there is nothing there, which
 * is the exact sentence this card exists to remove. `counted` is decided by the caller's own parts list,
 * because what counts as an item differs per category.
 */
export const previewOutcome = (problems: readonly string[], hasItems: boolean): PreviewOutcome =>
  problems.length > 0 ? 'unreadable' : hasItems ? 'counted' : 'empty'

/**
 * The words for a profile row that could not be read.
 *
 * The reason is the reader's own words (main's `parseBookmarks` says "the file is not valid JSON"), so it
 * is quoted rather than translated - the panel says what happened, the reason says what the file was.
 */
export const unreadableSentence = (reasons: readonly string[]): string =>
  reasons.length === 0 ? '' : `读不出来：${reasons.join('；')}`

/** The EN form, for the two windows that are not Chinese. */
export const unreadableSentenceEn = (reasons: readonly string[]): string =>
  reasons.length === 0 ? '' : `Could not read it: ${reasons.join('; ')}`

/** The preview button's label while the worker is counting, so the button is not silent for a second. */
export const previewBusyLabel = (language: 'zh-CN' | 'en'): string =>
  language === 'zh-CN' ? '正在预览…' : 'Previewing…'

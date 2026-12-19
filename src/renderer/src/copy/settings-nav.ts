/**
 * Copy for the settings section list's keyboard switching (#258). Kept outside `messages.ts`
 * because that catalog is frozen; the language comes from the same snapshot the rest of the
 * renderer uses, like the other settings copy modules.
 */
export type SettingsNavLanguage = 'zh-CN' | 'en'

export interface SettingsNavCopy {
  /** The quiet line under the wide nav list: arrows switch sections, Ctrl+1-9 jumps. */
  hint: string
}

export const settingsNavCopy = (language: SettingsNavLanguage): SettingsNavCopy =>
  language === 'en'
    ? { hint: '↑↓ Switch sections · Ctrl+1–9 jump' }
    : { hint: '↑↓ 切换分区 · Ctrl+1–9 直达' }

/**
 * Copy for the composer's "open settings" entry (#259). Kept outside `messages.ts` because that
 * catalog is frozen; the language comes from the same snapshot the rest of the renderer uses.
 */
export type SettingsAnchorCopyLanguage = 'zh-CN' | 'en'

export interface SettingsAnchorCopy {
  /** The small link in the composer that opens Settings at the API-key row. */
  openSettings: string
}

export const settingsAnchorCopy = (language: SettingsAnchorCopyLanguage): SettingsAnchorCopy =>
  language === 'en'
    ? { openSettings: 'Open settings' }
    : { openSettings: '打开设置' }

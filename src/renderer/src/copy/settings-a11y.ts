/**
 * Accessible names for the settings page that `messages.ts` cannot carry (#252): the catalog is
 * frozen, so this template lives beside the other settings copy modules and reads the same language
 * snapshot the rest of the renderer uses.
 */
export type SettingsA11yLanguage = 'zh-CN' | 'en'

/** The name a shortcut key button reads aloud: which action, the key it currently has, and what a click does. */
export const keyCaptureAriaLabel = (language: SettingsA11yLanguage, action: string, key: string): string =>
  language === 'en' ? `${action}: ${key}, click to rebind` : `${action}：${key}，点击重新绑定`

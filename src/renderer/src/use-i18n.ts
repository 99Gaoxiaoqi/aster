/**
 * The one place the renderer decides which language to draw in.
 *
 * Kept as a module-level value plus a hook rather than a React context: the setting is process-wide, it
 * changes about as often as the theme, and a context would add a provider to every component that renders
 * a string - which is most of them.
 *
 * The system locale comes from `navigator.language` here rather than from the main process: it is the same
 * locale, and it means this file needs no IPC and no waiting for a round trip before the first paint.
 */
import { useCallback } from 'react'

import { catalogs } from './messages'
import { MISSING_MARKER, missingText, resolveLanguage, translatorFor, type Language, type LanguageSetting } from './i18n'

let setting: LanguageSetting = 'system'

/** Called once at startup, and again whenever the settings page changes the language. */
export const setLanguageSetting = (next: LanguageSetting): void => {
  setting = next
}

export const currentLanguage = (systemLocale: string = navigatorLanguage()): Language => {
  return resolveLanguage(setting, systemLocale)
}

const navigatorLanguage = (): string => {
  // `navigator` is undefined when a test imports this file outside a window; the fallback is the source
  // language, which is what an unreadable locale resolves to anyway.
  return typeof navigator === 'undefined' ? '' : (navigator.language ?? '')
}

/** A `t(key, params)` bound to the current language. */
export const translateNow = (key: string, params?: Record<string, string | number>): string => {
  const language = currentLanguage()
  return translatorFor(catalogs[language])(key, params)
}

export const useTranslate = (): ((key: string, params?: Record<string, string | number>) => string) => {
  return useCallback((key: string, params) => translateNow(key, params), [])
}

/** True when a rendered string is a missing-key marker; used by tests, not by components. */
export const looksMissing = (text: string): boolean => text.includes(MISSING_MARKER) || text === missingText('')

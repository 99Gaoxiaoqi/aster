/**
 * The one place the renderer decides which language to draw in.
 *
 * Kept as a module-level value plus a subscription rather than a React context: the setting is process-wide,
 * it changes about as often as the theme, and a context would add a provider to every component that renders
 * a string - which is most of them.
 *
 * The subscription exists because a module-level value on its own does not re-render anything. Without it a
 * language change would apply to components mounted afterwards and leave everything already on screen in the
 * old language - a half-translated window that looks like a bug in the catalogs.
 *
 * The system locale comes from `navigator.language` rather than the main process: it is the same locale, and
 * it means the first paint does not wait for a round trip.
 */
import { useCallback, useSyncExternalStore } from 'react'

import { applyDocumentLanguage } from './apply-appearance'
import { catalogs } from './messages'
import { resolveLanguage, translatorFor, type Language, type LanguageSetting } from './i18n'

let setting: LanguageSetting = 'system'
const listeners = new Set<() => void>()

/** Called once at startup, and again whenever the settings page changes the language. */
export const setLanguageSetting = (next: LanguageSetting): void => {
  const changed = next !== setting
  setting = next
  // `<html lang>` follows the language actually drawn, not just the setting: assistive technology and
  // `:lang()` read it, and it has to be right after a reload too. Both paths (startup read and a live
  // change) arrive here, while the settings dialog may never have been opened - which is why the write
  // lives here rather than in the appearance pane. Guarded for tests that import this module in Node.
  if (typeof document !== 'undefined') applyDocumentLanguage(languageSnapshot(), document.documentElement)
  if (!changed) return
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const navigatorLanguage = (): string => {
  // `navigator` is undefined when a test imports this file outside a window; the fallback is the source
  // language, which is what an unreadable locale resolves to anyway.
  return typeof navigator === 'undefined' ? '' : (navigator.language ?? '')
}

/** A snapshot string, because `useSyncExternalStore` compares by identity and needs a primitive here. */
const languageSnapshot = (): Language => resolveLanguage(setting, navigatorLanguage())

export const currentLanguage = (systemLocale: string = navigatorLanguage()): Language => {
  return resolveLanguage(setting, systemLocale)
}

/**
 * The language the window is drawn in, for the surfaces that pick copy from somewhere other than the
 * catalog: the action table carries both languages in each row.
 *
 * It reads the same snapshot `useTranslate` does, and `useTranslate` is written in terms of it, so the two
 * cannot disagree about what language the window is in.
 */
export const useLanguage = (): Language =>
  useSyncExternalStore(subscribe, languageSnapshot, languageSnapshot)

/** A `t(key, params)` bound to the current language, re-rendering its component when the language changes. */
export const useTranslate = (): ((key: string, params?: Record<string, string | number>) => string) => {
  const language = useLanguage()
  return useCallback(
    (key: string, params) => translatorFor(catalogs[language])(key, params),
    [language]
  )
}

/** For code outside a component: the same lookup, without the subscription. */
export const translateNow = (key: string, params?: Record<string, string | number>): string => {
  return translatorFor(catalogs[currentLanguage()])(key, params)
}

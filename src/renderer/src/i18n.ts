/**
 * Translation: the smallest thing that can be done correctly.
 *
 * No library. What i18n libraries sell is plural rules and namespaces; this app has neither, and a
 * dependency would arrive with its own notion of what "missing" means - which is the one decision that
 * matters here.
 *
 * The rule that shapes this file: **a missing string must be visible.** The failure mode of translation
 * is not a crash, it is a screen that quietly shows `settings.title` to a user, or shows Chinese inside
 * an English page. Both look like a working app to whoever wrote it and an unfinished one to whoever
 * reads it, so the fallback here is a marker nobody can mistake for content.
 */

export type Language = 'zh-CN' | 'en'

/** What the user picked. `system` follows the OS locale. */
export type LanguageSetting = 'system' | Language

export type Catalog = Record<string, string>

/** Deliberately ugly, deliberately greppable, deliberately not a key. */
export const MISSING_MARKER = '⟦missing:'

export const missingText = (key: string): string => `${MISSING_MARKER}${key}⟧`

/**
 * The language to render in.
 *
 * Falls back to zh-CN rather than to English: this app's own copy was written in Chinese first, so if a
 * locale is unreadable the strings that certainly exist are the Chinese ones.
 */
export const resolveLanguage = (setting: LanguageSetting, systemLocale: string): Language => {
  if (setting === 'en' || setting === 'zh-CN') return setting
  // A system locale arrives as `en-US`, `zh-Hans-CN`, `zh_CN.UTF-8`, or occasionally as nothing at all.
  const normalised = String(systemLocale ?? '').trim().toLowerCase()
  if (normalised.startsWith('en')) return 'en'
  if (normalised.startsWith('zh')) return 'zh-CN'
  return 'zh-CN'
}

/**
 * Replace `{name}` placeholders.
 *
 * A parameter the caller forgot stays on screen as `{name}`. That is visible, and it is the same
 * principle as the missing-key marker: the alternative is an empty date or a `NaN` that reads like data.
 */
export const interpolate = (text: string, params?: Record<string, string | number>): string => {
  if (params === undefined) return text
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name]
    return value === undefined ? whole : String(value)
  })
}

/** Translate one key, or return a marker that says which key was missing. */
export const translate = (catalog: Catalog, key: string, params?: Record<string, string | number>): string => {
  const template = catalog[key]
  if (template === undefined || template.trim() === '') return missingText(key)
  return interpolate(template, params)
}

/** A translator bound to one catalog, for components that render many strings. */
export const translatorFor = (catalog: Catalog): ((key: string, params?: Record<string, string | number>) => string) => {
  return (key, params) => translate(catalog, key, params)
}

export interface CatalogAudit {
  /** Present in one language and absent in the other - either direction is a bug in one screen. */
  missing: Array<{ key: string; absentIn: Language }>
  /** Present but blank: renders as nothing, which is worse than a marker because it looks intentional. */
  blank: string[]
  /** Keys defined but never used. Not an error, but a list worth seeing rather than guessing about. */
  unused: string[]
}

const keysOf = (catalog: Catalog): string[] => Object.keys(catalog).filter((key) => catalog[key] !== undefined)

/**
 * Compare the two catalogs.
 *
 * `used` is the set of keys the code actually asks for; passing it turns "is this key spelled the same
 * in both files" into "does every string the app can ask for exist in every language". Without it the
 * audit cannot see a key that was deleted from both files while a call site still asks for it.
 */
export const auditCatalogs = (
  zh: Catalog,
  en: Catalog,
  used?: Iterable<string>
): CatalogAudit => {
  const zhKeys = new Set(keysOf(zh))
  const enKeys = new Set(keysOf(en))
  const missing: Array<{ key: string; absentIn: Language }> = []

  for (const key of zhKeys) if (!enKeys.has(key)) missing.push({ key, absentIn: 'en' })
  for (const key of enKeys) if (!zhKeys.has(key)) missing.push({ key, absentIn: 'zh-CN' })

  const blank: string[] = []
  for (const [key, value] of Object.entries(zh)) if (value.trim() === '') blank.push(`zh-CN:${key}`)
  for (const [key, value] of Object.entries(en)) if (value.trim() === '') blank.push(`en:${key}`)

  const unused: string[] = []
  if (used !== undefined) {
    const wanted = new Set(used)
    for (const key of new Set([...zhKeys, ...enKeys])) if (!wanted.has(key)) unused.push(key)
  }

  return { missing, blank, unused }
}

/** Every `{placeholder}` in a template, so a test can check the two languages agree about them. */
export const placeholdersOf = (text: string): string[] => {
  const found = new Set<string>()
  for (const match of text.matchAll(/\{(\w+)\}/g)) found.add(match[1] ?? '')
  found.delete('')
  return [...found].sort()
}

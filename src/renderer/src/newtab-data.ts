/**
 * Reading the blob the main process injects into the new-tab document.
 *
 * Kept out of the `.tsx` for a practical reason as well as a structural one: `tsconfig.test.json` has no
 * `jsx` setting, so a test cannot import a `.tsx` at all. Everything decidable lives here; the component only
 * draws.
 *
 * Every branch is defensive. This is the first screen a person sees, so a malformed blob has to produce the
 * fresh-profile page rather than a stack trace.
 */
import type { NewtabEntry, NewtabInput } from './newtab-model'

/** The shape the main process injects. Every field is optional: a page with no data still has to draw. */
export interface InjectedNewtabData {
  closed?: Array<{ url?: unknown; title?: unknown }>
  frequent?: Array<{ url?: unknown; title?: unknown; visitCount?: unknown }>
  language?: unknown
}

const asEntries = (value: unknown): NewtabEntry[] => {
  if (!Array.isArray(value)) return []
  const out: NewtabEntry[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const url = (entry as { url?: unknown }).url
    const title = (entry as { title?: unknown }).title
    if (typeof url !== 'string') continue
    out.push({ url, title: typeof title === 'string' ? title : '' })
  }
  return out
}

export const readInjectedData = (value: unknown): NewtabInput => {
  const data = (value !== null && typeof value === 'object' ? value : {}) as InjectedNewtabData
  const frequent: Array<NewtabEntry & { visitCount: number }> = []
  if (Array.isArray(data.frequent)) {
    for (const entry of data.frequent) {
      if (entry === null || typeof entry !== 'object') continue
      const url = (entry as { url?: unknown }).url
      if (typeof url !== 'string') continue
      const title = (entry as { title?: unknown }).title
      const visitCount = (entry as { visitCount?: unknown }).visitCount
      frequent.push({
        url,
        title: typeof title === 'string' ? title : '',
        // A non-finite count cannot reach the model: it prints as "NaN" in a row and sorts nowhere.
        visitCount: typeof visitCount === 'number' && Number.isFinite(visitCount) ? visitCount : 0
      })
    }
  }
  return { closed: asEntries(data.closed), frequent }
}

/**
 * The language the shell is using.
 *
 * Injected rather than read from the locale: someone on a Chinese system who chose English must get an English
 * new-tab page, and `navigator.language` knows nothing about that choice.
 */
export const readInjectedLanguage = (value: unknown): 'system' | 'zh-CN' | 'en' => {
  const language = value !== null && typeof value === 'object' ? (value as InjectedNewtabData).language : undefined
  return language === 'zh-CN' || language === 'en' ? language : 'system'
}

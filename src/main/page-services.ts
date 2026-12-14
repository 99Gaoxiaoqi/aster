/**
 * The page-side services: font scale, the translate provider/model choices, in-page translation,
 * history matching and the activity recorder's event path.
 *
 * Moved out of `agent`'s counterpart, `src/main/index.ts` (#151 cut 1). The nine functions are the
 * originals, character for character: the only new line inside the module is the dependency
 * destructuring at the top of the factory, and every one of the seven thunks is called at the same
 * moment it was called before (per use, never captured once at construction). That matters because
 * `settings` and `activityRuntime` are both assigned after this module is loaded.
 *
 * Why a factory rather than module state: `index.ts` owns the only instances of these stores, and the
 * composition root is the one place allowed to know that. Passing thunks keeps "who reads which store"
 * visible at the call site — `createPageServices({ settings: () => settings, … })` — instead of hiding
 * it behind an import.
 */

import type { ActivityTraceEvent } from './browser-manager'
import type { HistoryListRow } from './history-import'
import { mergeHistoryRows } from './history-import'
import type { RankedVisit } from './history-rank'
import type { HistoryStore } from './history-store'
import { loadImportedHistory } from './imported-history-store'
import type { PageTranslateHost } from './browser-manager'
import { pageTranslatePrompt, parseBatchAnswer } from './page-translate-model'
import type { ActivityRuntime } from './activity-runtime'
import type { SettingsStore } from './settings-store'
import { requestTranslation } from './translate-request'
import { translateIntoFor, translationModels, type TranslateInto } from './translate'
import { providerConfigured, providerTransportReady } from '../shared/provider-readiness'
import { pageCopy, type PageLanguage } from '../shared/page-copy'
import type { ProviderConfig } from '../shared/types'

/** Every dependency is a thunk: all seven change after module load, and each was read per call before. */
export interface PageServiceDeps {
  settings: () => SettingsStore | null
  /** The stores of the profile that is active *now* (address bar ranking). */
  currentStores: () => { history: HistoryStore }
  /** The stores of a named profile (history list, which is per profile). */
  storesFor: (profileId: string) => { history: HistoryStore }
  profileFile: (profileId: string, file: string) => string
  activeProfileId: () => string
  activityRuntime: () => ActivityRuntime | null
  pageLanguage: () => PageLanguage
}

export interface PageServices {
  pageFontScale: () => number
  translateProvider: () => ProviderConfig | null
  translateModels: () => string[]
  recallProvider: () => ProviderConfig | null
  historySuggest: (query: string, limit: number) => RankedVisit[]
  translateBlockTexts: (texts: readonly string[], into: TranslateInto) => Promise<readonly (string | null)[]>
  pageTranslateHost: PageTranslateHost
  historyListRows: (
    options?: { query?: string; limit?: number },
    profileId?: string
  ) => { rows: HistoryListRow[]; total: number; problems: readonly string[] }
  recordActivityTrace: (event: ActivityTraceEvent) => void
}

export function createPageServices(deps: PageServiceDeps): PageServices {
  const { settings, currentStores, storesFor, profileFile, activeProfileId, activityRuntime, pageLanguage } = deps

const pageFontScale = (): number => settings()?.getAppearance().fontScale ?? 1

/** The provider the translate page can use, or null when none is configured or ready. */
const translateProvider = (): ProviderConfig | null => {
  const provider = settings()?.get().provider
  return providerTransportReady(provider) ? provider : null
}

/** The models the translate page tries, in order; empty when the provider cannot translate. */
const translateModels = (): string[] => {
  const provider = settings()?.get().provider
  return providerTransportReady(provider) ? translationModels(settings()?.getAgentModels()?.translate, provider.model) : []
}

/** The provider that can widen a recall search, or null when none is configured. */
const recallProvider = (): ProviderConfig | null => {
  const provider = settings()?.get().provider
  return providerConfigured(provider) ? provider : null
}

/** History matches over the active profile, ranked. */
const historySuggest = (query: string, limit: number): RankedVisit[] =>
  currentStores().history.suggest({ query, limit })

/**
 * Translate a batch of page blocks, in order, with the configured model first and the conversation
 * model as the fallback.
 *
 * The answer is a JSON array; a short array is a partial answer and its missing slots stay `null`
 * (those blocks keep their original text), not an error for the whole batch. Every model failing is
 * the only thrown case, because the caller has a page to leave as it was.
 */
async function translateBlockTexts(
  texts: readonly string[],
  into: TranslateInto
): Promise<readonly (string | null)[]> {
  const provider = settings()?.get().provider
  const copy = pageCopy(pageLanguage()).translate
  if (!providerTransportReady(provider)) throw new Error(copy.noProvider)
  const models = translationModels(settings()?.getAgentModels()?.translate, provider.model)
  if (models.length === 0) throw new Error(copy.noProvider)
  let lastError = copy.failed
  for (const model of models) {
    const outcome = await requestTranslation(provider, model, pageTranslatePrompt(texts, into), into, copy.noAnswer)
    if (outcome.translated === undefined) {
      lastError = outcome.error ?? copy.failed
      continue
    }
    const parsed = parseBatchAnswer(outcome.translated, texts.length)
    if (parsed.ok) return parsed.texts
    lastError = copy.noAnswer
  }
  throw new Error(lastError)
}

/** In-page translation's model side and site rules, read through the settings store on every call. */
const pageTranslateHost: PageTranslateHost = {
  ready: () => {
    const provider = settings()?.get().provider
    return (
      providerTransportReady(provider) &&
      translationModels(settings()?.getAgentModels()?.translate, provider.model).length > 0
    )
  },
  target: () => translateIntoFor(pageLanguage()),
  translate: (texts, into) => translateBlockTexts(texts, into),
  sites: () => settings()?.getTranslateSites() ?? { auto: [], never: [] },
  setSites: (patch) => settings()?.setTranslateSites(patch) ?? { auto: [], never: [] },
  language: () => pageLanguage()
}


/**
 * "Find in what you've seen", as a page.
 *
 * History answers immediately; the model may add words, never delay the answer past a few seconds. The
 * wait is bounded here rather than in the page because a `WebContentsView` has no renderer of its own
 * for this document: the response is already the page. On timeout or any failure the local matches are
 * drawn with a note saying the model did not answer - a blank page would look like "you have seen
 * nothing", which is a different and false statement.
 */
/**
 * The rows both history surfaces draw: the live store plus the imported file, deduplicated for display.
 *
 * Deliberately separate from `HistoryStore.suggest()`: the address bar ranks raw visits by frequency, and the
 * display merge collapses each url to its newest visit. Feeding this list to the ranker would turn every url's
 * count into 1 - which is why `mergeForHistoryList` returns a wrapper with `forDisplayOnly`, and why this
 * function is only called from the list paths, never from the suggest handler.
 */
function historyListRows(
  options: { query?: string; limit?: number } = {},
  profileId: string = activeProfileId()
): {
  rows: HistoryListRow[]
  total: number
  problems: readonly string[]
} {
  const stores = storesFor(profileId)
  // A profile's imported history is its own file, next to its history store: one account's imported
  // pages are not another's. Default's is the path every pre-profile import wrote.
  const imported = loadImportedHistory(profileFile(profileId, 'history-imported.jsonl'))
  const own =
    stores.history.list(options.query === undefined ? { limit: 1_000 } : { query: options.query, limit: 1_000 })
  return {
    rows: mergeHistoryRows(own, imported.records, options),
    total: stores.history.count() + imported.records.length,
    problems: imported.problems
  }
}


/**
 * The activity recorder's event path, shared by every regular window.
 *
 * Private and Little managers have `traceSink: null`; this function is never reached from them. Tab
 * ids are process-wide, so one recorder can hold all regular windows without a window key.
 */
function recordActivityTrace(event: ActivityTraceEvent): void {
  if (event.kind === 'opened') {
    activityRuntime()?.opened({
      id: event.tabId,
      url: event.url,
      title: event.title,
      private: event.private,
      agent: event.agent
    })
  } else if (event.kind === 'title') {
    activityRuntime()?.title(event.tabId, event.title)
  } else if (event.kind === 'dom-ready') {
    activityRuntime()?.domReady(event.tabId)
  } else if (event.kind === 'navigate') {
    activityRuntime()?.navigation({
      tabId: event.tabId,
      url: event.url,
      isSameDocument: event.isSameDocument,
      rendererInitiated: false,
      index: event.index,
      length: event.length
    })
  } else {
    activityRuntime()?.closed(event.tabId)
  }
}

  return {
    pageFontScale,
    translateProvider,
    translateModels,
    recallProvider,
    historySuggest,
    translateBlockTexts,
    pageTranslateHost,
    historyListRows,
    recordActivityTrace
  }
}

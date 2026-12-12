/**
 * `aster://translate` - the selection-translation page.
 *
 * The request happens in main rather than in the renderer for one reason that matters: the api key
 * lives in this process, and a page that could ask a model anything would be a way around the agent's
 * own tool permissions. This file decides what state to draw; the model call itself is
 * `translate-request.ts`, and the markup is `translate-page.ts`.
 *
 * What it takes from the root is a narrow action face, not the settings store: the ready provider (or
 * null), the model chain to try, and one request function. A page that saw `SettingsStore` could read
 * anything else in it; one that sees these three cannot.
 */

import type { PageLanguage } from '../../../shared/page-copy'
import { pageCopy } from '../../../shared/page-copy'
import type { ProviderConfig } from '../../../shared/types'
import { TRANSLATE_CSS, renderTranslatePage } from '../../translate-page'
import type { requestTranslation as RequestTranslation } from '../../translate-request'
import { alreadyInTarget, selectionProblem, translateIntoFor } from '../../translate'
import { pageTokens } from '../page-tokens'
import type { AsterPageDeps } from '../types'

export interface TranslatePageDeps {
  /** The language the page is drawn in. */
  pageLanguage: () => PageLanguage
  /** The appearance font scale, from the settings store. */
  pageFontScale: () => number
  /** The provider that can serve a translation, or null when none is configured or ready. */
  provider: () => ProviderConfig | null
  /** The models to try, in order; empty when the provider cannot translate. */
  models: () => string[]
  /** One request, with the failure turned into a sentence rather than thrown. */
  requestTranslation: typeof RequestTranslation
  /** The one HTML escaper the root uses. */
  escapeHtml: (value: string) => string
}

export async function translatePage(url: URL, deps: TranslatePageDeps): Promise<string> {
  const lang = deps.pageLanguage()
  const copy = pageCopy(lang).translate
  const into = translateIntoFor(lang)
  const style = pageTokens(deps.pageFontScale()) + TRANSLATE_CSS
  const text = url.searchParams.get('text') ?? ''
  const state = url.searchParams.get('state') ?? ''
  const retryHref = `aster://translate?state=pending&text=${encodeURIComponent(text)}`

  const problem =
    state === 'empty'
      ? url.searchParams.get('reason') ?? copy.empty
      : selectionProblem(text, undefined, { empty: copy.selectText, tooLong: copy.tooLong })
  if (problem !== null) {
    return renderTranslatePage({
      state: 'error',
      reason: problem,
      escape: deps.escapeHtml,
      style,
      lang,
      // Retrying an empty selection cannot produce a different answer; retrying a too-long one would
      // send the same text. The link appears only when there is something that can change.
      ...(text.trim() === '' ? {} : { retryHref })
    })
  }

  // Asking a model to translate Chinese into Chinese spends a request to be told nothing. This is the
  // one skip the app can decide without guessing (see `alreadyInTarget`), and it is said out loud.
  if (alreadyInTarget(text, into)) {
    return renderTranslatePage({
      state: 'done',
      translated: text.trim(),
      note: copy.already,
      escape: deps.escapeHtml,
      style,
      lang
    })
  }

  const provider = deps.provider()
  const models = provider === null ? [] : deps.models()
  if (provider === null || models.length === 0) {
    return renderTranslatePage({ state: 'error', reason: copy.noProvider, retryHref, escape: deps.escapeHtml, style, lang })
  }

  let lastError = copy.failed
  for (const [attempt, model] of models.entries()) {
    const outcome = await deps.requestTranslation(provider, model, text, into, copy.noAnswer)
    if (outcome.translated !== undefined) {
      return renderTranslatePage({
        state: 'done',
        translated: outcome.translated,
        original: text,
        ...(attempt === 0 ? {} : { note: copy.fallback }),
        escape: deps.escapeHtml,
        style,
        lang
      })
    }
    lastError = outcome.error ?? copy.failed
  }

  return renderTranslatePage({ state: 'error', reason: lastError, retryHref, escape: deps.escapeHtml, style, lang })
}

export async function translatePageRoute(url: URL, deps: AsterPageDeps): Promise<Response> {
  const html = await translatePage(url, {
    pageLanguage: deps.pageLanguage,
    pageFontScale: deps.pageFontScale,
    provider: deps.translateProvider,
    models: deps.translateModels,
    requestTranslation: deps.requestTranslation,
    escapeHtml: deps.escapeHtml
  })
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  })
}

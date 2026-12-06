/**
 * The translation the rest of main calls: a block of page text in, a translation or a sentence
 * about why not out.
 *
 * The request shape and the model plan already live in `translate.ts`; this file only binds them to
 * the provider the app has configured and to the real network. The dependency is a function rather
 * than a module-level `net.fetch` so the failure paths can be exercised with a stand-in.
 */
import { net } from 'electron'
import type { Settings } from '../shared/types'
import {
  requestBlock,
  translationModels,
  type TranslationFetch,
  type TranslationOutcome,
  type TranslateInto
} from './translate'

/** The provider is usable when it has an address and a key; the model is chosen separately. */
export const providerReady = (provider: Settings['provider'] | undefined): boolean =>
  provider !== undefined && provider.apiKey.trim() !== '' && provider.baseUrl.trim() !== ''

export class TranslationService {
  constructor(
    private readonly settings: () => Settings,
    private readonly fetchFn: TranslationFetch = (url, init) => net.fetch(url, init)
  ) {}

  /** The models a block may use, in order: the translate choice, then the conversation's. */
  models(): string[] {
    return translationModels(this.settings().agentModels.translate, this.settings().provider.model)
  }

  ready(): boolean {
    return providerReady(this.settings().provider) && this.models().length > 0
  }

  async one(text: string, into: TranslateInto, noAnswer: string): Promise<TranslationOutcome> {
    const settings = this.settings()
    if (!providerReady(settings.provider)) return { error: noAnswer }
    return requestBlock(this.fetchFn, settings.provider, this.models(), text, into, noAnswer)
  }

  /**
   * Several blocks, four requests at a time.
   *
   * Ordered answers: the page joins them to the blocks that asked. Four rather than all at once
   * because a page is one person's reading, and a provider that rate-limits the whole page because
   * eight requests arrived together has made the feature slower than translating nothing.
   */
  async batch(texts: readonly string[], into: TranslateInto, noAnswer: string): Promise<TranslationOutcome[]> {
    const settings = this.settings()
    const models = this.models()
    if (!providerReady(settings.provider) || models.length === 0) {
      return texts.map(() => ({ error: noAnswer }))
    }
    const results: TranslationOutcome[] = new Array(texts.length)
    let next = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next
        next += 1
        const text = texts[index]
        if (text === undefined) return
        results[index] = await requestBlock(this.fetchFn, settings.provider, models, text, into, noAnswer)
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    return results
  }
}

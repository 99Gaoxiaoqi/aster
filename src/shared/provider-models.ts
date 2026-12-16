/**
 * The model ids the provider card offers in its dropdown.
 *
 * The card owns `provider.model`; the catalog owns which ids the endpoint actually reported
 * (`withConfiguredModel` puts the configured one first, then whatever `/models` answered). Both in-app
 * runners are handed that same block, so the two lists are one list twice - this file is what makes it
 * one list once, with the configured id first.
 *
 * The CLIs are left out on purpose. A `claude-code` model (`sonnet`) is not a provider model, and
 * offering it beside `provider.model` would let a person save an id the in-app runners cannot request.
 * With nothing discovered the list is empty, which is the caller's signal to keep the free-text field:
 * the dropdown may not be the only way to name a model.
 */
import { DIRECT_ENGINE, PI_ENGINE, engineById, type EngineInfo } from './engines'

export const providerModelChoices = (engines: readonly EngineInfo[] | undefined): string[] => {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const engineId of [PI_ENGINE, DIRECT_ENGINE]) {
    const engine = engineById(engines ?? [], engineId)
    for (const model of engine?.models ?? []) {
      const id = model.id.trim()
      if (id === '' || seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

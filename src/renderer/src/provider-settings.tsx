import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import type { PublicSettings } from './bridge'
import { readableError } from './surface-error'
import { useShell } from './store'
import { useLanguage, useTranslate } from './use-i18n'
import {
  normalizeProviderBaseUrl,
  providerBaseWasAdjusted,
  providerEndpoint
} from '../../shared/provider-endpoint'
import { providerModelChoices } from '../../shared/provider-models'
import {
  providerModelCustomFieldLabel,
  providerModelCustomLabel,
  providerModelHint
} from './copy/engine-settings'
import { SavedNotice, Toggle } from './setting-controls'

/**
 * The model connection, as a settings section rather than a modal.
 *
 * It used to be a dialog opened from the sidebar footer, which meant settings lived in two places and
 * the one with the provider in it looked like a different product. It is the first section here
 * because without a model the agent has nothing to do.
 *
 * Every write answers with what the store kept, so the fields show the saved value rather than the
 * typed one. The key is never read back: a filled placeholder means "there is one", not "here it is".
 *
 * The model field is a list of what this endpoint has actually answered, because typing an id from
 * memory is how a person ends up with a plausible model that does not exist. It is not a gate: with
 * nothing discovered - or with the id the person wants missing from the list - 「自定义…」 keeps the
 * free-text field, because probing can be silent and a network probe must never be the only door.
 *
 * The CLIs' failures are not repeated here. This card is about the key and the address; an engine that
 * was found and would not run is stated once, in the engines card below, together with the step that
 * fixes it. The same sentence printed twice on one screen is how a person learns to skim both.
 */
export function ProviderSettings(): ReactElement {
  const t = useTranslate()
  const language = useLanguage()
  const settings = useShell((state) => state.settings)
  const setSettings = useShell((state) => state.setSettings)
  const engines = useShell((state) => state.agent.engines)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [customModel, setCustomModel] = useState(false)
  const [protocol, setProtocol] = useState<'openai-chat' | 'anthropic-messages'>('openai-chat')
  const [supportsImages, setSupportsImages] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState(0)

  // What the catalog offers, configured id first: `/models` answers arrive after this card is on
  // screen, so the list is read on every render rather than captured once.
  const modelChoices = providerModelChoices(engines)
  const choicesRef = useRef(modelChoices)
  choicesRef.current = modelChoices
  const offerList = modelChoices.length > 0
  const showCustomField = !offerList || customModel

  // Seeded from the store, and re-seeded only when the provider actually changes: re-seeding on every
  // store write would overwrite a half-typed address when another section saves a preference. The
  // choice mode follows the seeded id, so a saved id that is not in the list opens the text field
  // instead of silently selecting a different model.
  useEffect(() => {
    if (settings === null) return
    setBaseUrl(settings.provider.baseUrl)
    setModel(settings.provider.model)
    setCustomModel(!choicesRef.current.includes(settings.provider.model))
    setProtocol(settings.provider.protocol)
    setSupportsImages(settings.provider.supportsImages)
  }, [
    settings?.provider.baseUrl,
    settings?.provider.model,
    settings?.provider.protocol,
    settings?.provider.supportsImages
  ])

  // What the app will actually request. Shown while typing, because normalization is the one thing
  // that can change the address after the person stopped looking at it.
  const trimmedBaseUrl = baseUrl.trim()
  const resolvedEndpoint = trimmedBaseUrl === '' ? '' : providerEndpoint(trimmedBaseUrl, protocol)
  const baseAdjusted = providerBaseWasAdjusted(trimmedBaseUrl)

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    setSavedAt(0)
    try {
      const stored: PublicSettings = await window.aster.settings.saveProvider({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        protocol,
        supportsImages,
        apiKey: apiKey.trim()
      })
      setSettings(stored)
      setApiKey('')
      setSavedAt(Date.now())
      // A saved id that the list already holds goes back to the list; one it does not is the case the
      // text field exists for, and reopening the card on it would hide the id that was just saved.
      setCustomModel(!choicesRef.current.includes(stored.provider.model))
    } catch (caught) {
      setError(readableError(caught))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-label={t('settings.agentSection')} className="provider-section">
      <h3>{t('settings.agentSection')}</h3>

      <label className="field">
        <span>{t('provider.baseUrl')}</span>
        <input onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" value={baseUrl} />
      </label>
      {/* One line, because the convention is the fix: the address ends at the version segment, and an
          address that stops earlier is normalized on save. Two examples cover both shipped providers. */}
      <p className="hint">{t('provider.baseUrlHint')}</p>
      {resolvedEndpoint === '' ? null : (
        <p className="hint">
          {t('provider.resolvedEndpoint', { url: resolvedEndpoint })}
          {baseAdjusted
            ? ` ${t('provider.endpointAdjusted', { base: normalizeProviderBaseUrl(trimmedBaseUrl) })}`
            : ''}
        </p>
      )}
      <label className="field">
        <span>{t('provider.protocol')}</span>
        <select
          aria-label={t('provider.protocol')}
          onChange={(event) => setProtocol(event.target.value as 'openai-chat' | 'anthropic-messages')}
          value={protocol}
        >
          <option value="openai-chat">OpenAI Chat Completions</option>
          <option value="anthropic-messages">Anthropic Messages</option>
        </select>
      </label>
      <div className="field">
        <span>{t('provider.model')}</span>
        {offerList ? (
          <select
            aria-label={t('provider.model')}
            onChange={(event) => {
              const next = event.target.value
              if (next === '') {
                setCustomModel(true)
                return
              }
              setCustomModel(false)
              setModel(next)
            }}
            value={customModel ? '' : model}
          >
            <option value="">{providerModelCustomLabel(language)}</option>
            {modelChoices.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        ) : null}
        {showCustomField ? (
          <input
            aria-label={providerModelCustomFieldLabel(language)}
            onChange={(event) => {
              setCustomModel(true)
              setModel(event.target.value)
            }}
            placeholder="gpt-4.1-mini"
            value={model}
          />
        ) : null}
        {offerList ? <small>{providerModelHint(language)}</small> : null}
      </div>
      <div className="field">
        <span title={t('provider.supportsImagesHint')}>{t('provider.supportsImages')}</span>
        <Toggle
          checked={supportsImages}
          label={t('provider.supportsImages')}
          onChange={(next) => setSupportsImages(next)}
        />
      </div>
      <label className="field">
        <span title={t('provider.keyHint')}>{t('provider.apiKey')}</span>
        <input
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={settings?.provider.hasKey ? t('provider.keySaved') : t('provider.keyRequired')}
          type="password"
          value={apiKey}
        />
      </label>

      {error !== null ? <p className="settings-error" role="alert">{error}</p> : null}
      <div className="provider-actions">
        <SavedNotice at={savedAt} inline text={t('settings.saved')} />
        <button className="primary" disabled={saving} onClick={() => void save()} type="button">
          {saving ? t('provider.saving') : t('provider.save')}
        </button>
      </div>
    </section>
  )
}

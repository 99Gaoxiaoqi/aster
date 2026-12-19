import { useEffect, useState } from 'react'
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
import { ResetDefaultButton, useResetDefaults } from './settings-reset'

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
 * The model field is a list of what this endpoint has actually answered, beside a text field that is
 * always editable, because typing an id from memory is how a person ends up with a plausible model
 * that does not exist. The text field is not a fallback: probing can answer nothing, and even when it
 * answers, the id a person wants may not be in the list.
 *
 * There is deliberately no "custom mode". The catalog always echoes the configured id back into the
 * engine's model list (`withConfiguredModel` puts it first and flags it as the default), so a saved id
 * is by construction IN the list - which means "is this id in the list" cannot tell the card whether it
 * was typed, and a mode derived from it would silently flip back to the list on reopen. Two controls on
 * one value say the same thing without pretending to know where the id came from.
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
  const [protocol, setProtocol] = useState<'openai-chat' | 'anthropic-messages'>('openai-chat')
  const [supportsImages, setSupportsImages] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState(0)
  const { isDefault, refresh, announce } = useResetDefaults()

  // What the catalog offers, configured id first: `/models` answers arrive after this card is on
  // screen, so the list is read on every render rather than captured once.
  const modelChoices = providerModelChoices(engines)
  const offerList = modelChoices.length > 0
  // The list's own value: the saved id when it is one of the options, else the 「自定义…」 row. It is
  // not a mode - the text field below always holds the same value either way.
  const listedModel = modelChoices.includes(model)

  // Seeded from the store, and re-seeded only when the provider actually changes: re-seeding on every
  // store write would overwrite a half-typed address when another section saves a preference.
  useEffect(() => {
    if (settings === null) return
    setBaseUrl(settings.provider.baseUrl)
    setModel(settings.provider.model)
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
      refresh()
    } catch (caught) {
      setError(readableError(caught))
    } finally {
      setSaving(false)
    }
  }

  const resetKey = async (key: string): Promise<void> => {
    setSaving(true)
    setError(null)
    setSavedAt(0)
    try {
      const result = await window.aster.settings.resetKey(key)
      if (result === null) return
      setSettings(result.settings)
      const provider = result.settings.provider
      if (key === 'provider.baseUrl') setBaseUrl(provider.baseUrl)
      else if (key === 'provider.model') setModel(provider.model)
      else if (key === 'provider.protocol') setProtocol(provider.protocol)
      else if (key === 'provider.supportsImages') setSupportsImages(provider.supportsImages)
      setSavedAt(Date.now())
      announce('settings.resetItemDone')
      refresh()
    } catch (caught) {
      setError(readableError(caught))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-label={t('settings.agentSection')} className="provider-section">
      <h3>{t('settings.agentSection')}</h3>

      <div data-settings-anchor="agent.baseUrl" className="field field-wide">
        <span>{t('provider.baseUrl')}</span>
        <input onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" value={baseUrl} />
        {!isDefault('provider.baseUrl', baseUrl) ? (
          <ResetDefaultButton disabled={saving} onReset={() => resetKey('provider.baseUrl')} />
        ) : null}
      </div>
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
      <div className="field">
        <span>{t('provider.protocol')}</span>
        <select
          aria-label={t('provider.protocol')}
          onChange={(event) => setProtocol(event.target.value as 'openai-chat' | 'anthropic-messages')}
          value={protocol}
        >
          <option value="openai-chat">OpenAI Chat Completions</option>
          <option value="anthropic-messages">Anthropic Messages</option>
        </select>
        {!isDefault('provider.protocol', protocol) ? (
          <ResetDefaultButton disabled={saving} onReset={() => resetKey('provider.protocol')} />
        ) : null}
      </div>
      <div className="field field-stack">
        <span>{t('provider.model')}</span>
        {offerList ? (
          <select
            aria-label={t('provider.model')}
            onChange={(event) => {
              const next = event.target.value
              // The empty row is 「自定义…」: it changes nothing, because the field below is already
              // showing the id and is already editable.
              if (next !== '') setModel(next)
            }}
            value={listedModel ? model : ''}
          >
            <option value="">{providerModelCustomLabel(language)}</option>
            {modelChoices.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        ) : null}
        <input
          aria-label={providerModelCustomFieldLabel(language)}
          onChange={(event) => setModel(event.target.value)}
          placeholder="gpt-4.1-mini"
          value={model}
        />
        {offerList ? <small>{providerModelHint(language)}</small> : null}
        {!isDefault('provider.model', model) ? (
          <ResetDefaultButton disabled={saving} onReset={() => resetKey('provider.model')} />
        ) : null}
      </div>
      <div className="field">
        <span title={t('provider.supportsImagesHint')}>{t('provider.supportsImages')}</span>
        <Toggle
          checked={supportsImages}
          label={t('provider.supportsImages')}
          onChange={(next) => setSupportsImages(next)}
        />
        {!isDefault('provider.supportsImages', supportsImages) ? (
          <ResetDefaultButton disabled={saving} onReset={() => resetKey('provider.supportsImages')} />
        ) : null}
      </div>
      <label data-settings-anchor="agent.apiKey" className="field">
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

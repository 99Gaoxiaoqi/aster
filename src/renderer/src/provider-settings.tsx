import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import type { PublicSettings } from './bridge'
import { readableError } from './surface-error'
import { useShell } from './store'
import { useTranslate } from './use-i18n'

/**
 * The model connection, as a settings section rather than a modal.
 *
 * It used to be a dialog opened from the sidebar footer, which meant settings lived in two places and
 * the one with the provider in it looked like a different product. It is the first section here
 * because without a model the agent has nothing to do.
 *
 * Every write answers with what the store kept, so the fields show the saved value rather than the
 * typed one. The key is never read back: a filled placeholder means "there is one", not "here it is".
 */
export function ProviderSettings(): ReactElement {
  const t = useTranslate()
  const settings = useShell((state) => state.settings)
  const setSettings = useShell((state) => state.setSettings)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [protocol, setProtocol] = useState<'openai-chat' | 'anthropic-messages'>('openai-chat')
  const [supportsImages, setSupportsImages] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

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

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    setSaved(false)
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
      setSaved(true)
    } catch (caught) {
      setError(readableError(caught))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-label={t('settings.agentSection')} className="provider-section">
      <h3>{t('settings.agentSection')}</h3>
      <p className="hint">{t('provider.intro')}</p>

      <label className="field">
        <span>{t('provider.baseUrl')}</span>
        <input onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" value={baseUrl} />
      </label>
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
      <label className="field">
        <span>{t('provider.model')}</span>
        <input onChange={(event) => setModel(event.target.value)} placeholder="gpt-4.1-mini" value={model} />
      </label>
      <label className="field">
        <span>{t('provider.supportsImages')}</span>
        <input
          aria-label={t('provider.supportsImages')}
          checked={supportsImages}
          onChange={(event) => setSupportsImages(event.target.checked)}
          type="checkbox"
        />
      </label>
      <p className="hint">{t('provider.supportsImagesHint')}</p>
      <label className="field">
        <span>{t('provider.apiKey')}</span>
        <input
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={settings?.provider.hasKey ? t('provider.keySaved') : t('provider.keyRequired')}
          type="password"
          value={apiKey}
        />
        <small>{t('provider.keyHint')}</small>
      </label>

      {error !== null ? <p className="chat-error" role="alert">{error}</p> : null}
      <div className="provider-actions">
        {saved ? <span className="hint">{t('settings.saved')}</span> : null}
        <button className="primary" disabled={saving} onClick={() => void save()} type="button">
          {saving ? t('provider.saving') : t('provider.save')}
        </button>
      </div>
    </section>
  )
}

/**
 * Settings › Agent › Web search: the service behind the agent's one `web_search` tool.
 *
 * The key is write-only across IPC. Saving it is a deliberate button press, not an on-change write:
 * a key typed into a field is not a key somebody meant to store, and a half-typed one saved on blur
 * would replace a working key with a broken one. The pane shows only whether a key exists.
 *
 * When the chosen service has no key the tool is absent from the agent's function table. Saying that
 * here is the point of the hint: a model that never sees the tool cannot tell the person why.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import type { SearchProviderId, SearchState } from '../../shared/search'
import { readableError } from './surface-error'
import { useTranslate } from './use-i18n'

const PROVIDER_NAME: Record<SearchProviderId, string> = {
  deepseek: 'DeepSeek',
  perplexity: 'Perplexity'
}

export function SearchSettings(): ReactElement {
  const t = useTranslate()
  const [state, setState] = useState<SearchState | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let mounted = true
    void window.aster.search
      .state()
      .then((next) => {
        if (mounted) setState(next)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [])

  const provider = state?.provider ?? 'deepseek'
  const connected = state?.providers.find((entry) => entry.id === provider)?.connected === true

  const run = async (action: () => Promise<SearchState | null>): Promise<void> => {
    setBusy(true)
    try {
      const next = await action()
      setState(next)
      setError(null)
      setDraft('')
    } catch (failure) {
      setError(readableError(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label={t('settings.searchTitle')} className="provider-section">
      <h3>{t('settings.searchTitle')}</h3>
      <p className="hint">{t('settings.searchIntro')}</p>
      <label className="field">
        <span>{t('settings.searchProvider')}</span>
        <select
          aria-label={t('settings.searchProvider')}
          disabled={busy || state === null}
          onChange={(event) =>
            void run(() => window.aster.search.setProvider(event.target.value as SearchProviderId))
          }
          value={provider}
        >
          {Object.entries(PROVIDER_NAME).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p className="hint">
        {connected ? t('settings.searchConnected', { provider: PROVIDER_NAME[provider] }) : t('settings.searchMissing')}
      </p>
      <label className="field">
        <span>{t('settings.searchKey')}</span>
        <input
          aria-label={t('settings.searchKey')}
          autoComplete="off"
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={connected ? t('settings.searchKeyReplace') : t('settings.searchKeyPlaceholder')}
          type="password"
          value={draft}
        />
      </label>
      <div className="provider-actions">
        <button
          className="primary"
          disabled={busy || draft.trim() === ''}
          onClick={() => void run(() => window.aster.search.connect(provider, draft))}
          type="button"
        >
          {t('settings.searchSave')}
        </button>
        {connected ? (
          <button
            className="skills-button"
            disabled={busy}
            onClick={() => void run(() => window.aster.search.disconnect(provider))}
            type="button"
          >
            {t('settings.searchRemove')}
          </button>
        ) : null}
      </div>
      {error !== null ? <p className="chat-error" role="alert">{error}</p> : null}
    </section>
  )
}

/**
 * Settings › Agent › Models: the engine and model each non-conversation job uses.
 *
 * The options come from the live engine catalog the agent reports, not from a hand-written list of
 * model names: a name typed here and absent there would be a choice that silently runs on something
 * else. "Follow the conversation" is the default and the value an untouched install keeps.
 *
 * The write is answered with what the store kept, so a selection whose engine disappeared shows the
 * sanitized result instead of the value that was clicked.
 */
import { useState } from 'react'
import type { ReactElement } from 'react'

import type { AgentModelChoice, AgentModelsSettings } from '../../shared/types'
import { readableError } from './surface-error'
import { useShell } from './store'
import { useTranslate } from './use-i18n'

type Job = keyof AgentModelsSettings

const FOLLOW: AgentModelChoice = { engineId: '', model: '' }

export function AgentModelsSettingsView(): ReactElement {
  const t = useTranslate()
  const settings = useShell((state) => state.settings)
  const agent = useShell((state) => state.agent)
  const setSettings = useShell((state) => state.setSettings)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const value = settings?.agentModels
  if (value === undefined) {
    return (
      <section aria-label={t('settings.agentModelsTitle')} className="provider-section">
        <h3>{t('settings.agentModelsTitle')}</h3>
        <p className="hint">{t('settings.agentModelsIntro')}</p>
        <p className="hint">{t('settings.notReady')}</p>
      </section>
    )
  }

  const options = (agent.engines ?? []).flatMap((engine) =>
    engine.models.map((model) => ({
      key: `${engine.id}\u0000${model.id}`,
      engineId: engine.id,
      model: model.id,
      label: `${engine.name} · ${model.name}`,
      usable: engine.state === 'ready'
    }))
  )

  const choose = async (job: Job, key: string): Promise<void> => {
    const chosen = options.find((option) => option.key === key)
    const next: AgentModelChoice = chosen === undefined ? FOLLOW : { engineId: chosen.engineId, model: chosen.model }
    try {
      const stored = await window.aster.settings.writeAgentModels({ [job]: next })
      setSaved(stored !== null)
      setError(null)
      if (stored !== null) {
        // The public settings are the shape every other section reads; re-read instead of patching
        // a second copy of the same fact in the renderer.
        setSettings(await window.aster.settings.get())
      }
    } catch (caught) {
      setSaved(false)
      setError(readableError(caught))
    }
  }

  const rows: Array<{ job: Job; label: string }> = [
    { job: 'subagent', label: t('settings.agentModelsSubagent') },
    { job: 'background', label: t('settings.agentModelsBackground') },
    { job: 'translate', label: t('settings.agentModelsTranslate') }
  ]

  const toggleSiteLearning = async (): Promise<void> => {
    try {
      await window.aster.settings.writeSiteLearning(!(settings?.siteLearning !== false))
      setSaved(true)
      setError(null)
      // Re-read: the store is the one place that decides what was kept.
      setSettings(await window.aster.settings.get())
    } catch (caught) {
      setSaved(false)
      setError(readableError(caught))
    }
  }

  return (
    <section aria-label={t('settings.agentModelsTitle')} className="provider-section">
      <h3>{t('settings.agentModelsTitle')}</h3>
      <p className="hint">{t('settings.agentModelsIntro')}</p>
      {rows.map(({ job, label }) => {
        const choice = value[job]
        return (
          <label className="field" key={job}>
            <span>{label}</span>
            <select
              aria-label={label}
              onChange={(event) => void choose(job, event.target.value)}
              value={choice.engineId === '' ? '' : `${choice.engineId}\u0000${choice.model}`}
            >
              <option value="">{t('settings.agentModelsFollow')}</option>
              {options.map((option) => (
                <option disabled={!option.usable} key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )
      })}
      <label className="field">
        <span>{t('settings.siteLearning')}</span>
        <input
          aria-label={t('settings.siteLearning')}
          checked={settings?.siteLearning !== false}
          onChange={() => void toggleSiteLearning()}
          type="checkbox"
        />
      </label>
      <p className="hint">{t('settings.siteLearningHint')}</p>
      {error !== null ? <p className="chat-error" role="alert">{error}</p> : null}
      {error === null && saved ? <p className="hint">{t('settings.agentModelsSaved')}</p> : null}
    </section>
  )
}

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
import { SavedNotice, Toggle } from './setting-controls'
import { ResetDefaultButton, useResetDefaults } from './settings-reset'

type Job = keyof AgentModelsSettings

const FOLLOW: AgentModelChoice = { engineId: '', model: '' }

export function AgentModelsSettingsView(): ReactElement {
  const t = useTranslate()
  const settings = useShell((state) => state.settings)
  const agent = useShell((state) => state.agent)
  const setSettings = useShell((state) => state.setSettings)
  const [savedAt, setSavedAt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const { isDefault, refresh, announce } = useResetDefaults()

  const value = settings?.agentModels
  if (value === undefined) {
    return (
      <section aria-label={t('settings.agentModelsTitle')} className="provider-section">
        <h3>{t('settings.agentModelsTitle')}</h3>
          <p className="settings-status">{t('settings.notReady')}</p>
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
      setSavedAt(stored !== null ? Date.now() : 0)
      setError(null)
      if (stored !== null) {
        // The public settings are the shape every other section reads; re-read instead of patching
        // a second copy of the same fact in the renderer.
        setSettings(await window.aster.settings.get())
        refresh()
      }
    } catch (caught) {
      setSavedAt(0)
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
      setSavedAt(Date.now())
      setError(null)
      // Re-read: the store is the one place that decides what was kept.
      setSettings(await window.aster.settings.get())
      refresh()
    } catch (caught) {
      setSavedAt(0)
      setError(readableError(caught))
    }
  }

  const resetKey = async (key: string): Promise<void> => {
    try {
      const result = await window.aster.settings.resetKey(key)
      if (result === null) return
      setSettings(result.settings)
      setSavedAt(Date.now())
      setError(null)
      announce('settings.resetItemDone')
      refresh()
    } catch (caught) {
      setSavedAt(0)
      setError(readableError(caught))
    }
  }

  return (
    <section aria-label={t('settings.agentModelsTitle')} className="provider-section">
      <h3>{t('settings.agentModelsTitle')}</h3>
      {rows.map(({ job, label }) => {
        const choice = value[job]
        return (
          <div className="field" key={job}>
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
            {!isDefault(`agentModels.${job}`, choice) ? (
              <ResetDefaultButton onReset={() => resetKey(`agentModels.${job}`)} />
            ) : null}
          </div>
        )
      })}
      <div className="field">
        <span title={t('settings.siteLearningHint')}>{t('settings.siteLearning')}</span>
        <Toggle
          checked={settings?.siteLearning !== false}
          label={t('settings.siteLearning')}
          onChange={() => void toggleSiteLearning()}
        />
        {!isDefault('siteLearning', settings?.siteLearning !== false) ? (
          <ResetDefaultButton onReset={() => resetKey('siteLearning')} />
        ) : null}
      </div>
      {error !== null ? <p className="settings-error" role="alert">{error}</p> : null}
      {error === null ? <SavedNotice at={savedAt} text={t('settings.agentModelsSaved')} /> : null}
    </section>
  )
}

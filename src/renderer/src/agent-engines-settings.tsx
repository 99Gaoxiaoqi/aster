/**
 * Settings › Agent › Engines: what Aster found, what each one can do, and one way to look again.
 *
 * The list is built by `engineSettingsRows` from the live catalog, so this component has no opinion
 * about which engines exist - it draws the four states the agent already decided and quotes the
 * agent's reason verbatim. That is deliberate: "not installed" and "installed but it will not run"
 * are two different sentences with two different fixes, and a settings page that rewords them into
 * one is how somebody reinstalls a CLI that was already there.
 *
 * The rows are split into ours and "on this computer" (`engineSettingsGroups`) because that is the
 * difference a person acts on. Each ready row carries its own model list, so choosing an engine *is*
 * choosing the model it runs: the pair used to be decided behind the click by whatever that engine was
 * last used with, which meant Settings named a model it had not shown anybody.
 *
 * The re-check below is the only place that offers re-probing. The provider section used to carry a
 * second 「重新检测引擎」 button beside the key field; it was removed rather than kept, for three
 * reasons that each stand alone: that section is about the key and the address, re-probing engines is
 * a different question; saving a provider already re-probes (`saveProvider` calls `agent.configure`),
 * so the button was redundant even for somebody who stayed on that pane; and two buttons doing one
 * thing on one screen teach a person to trust neither. Do not add it back.
 *
 * Each usable row also carries 「使用」: the engine and model new conversations start on. That is a
 * different job from re-probing - it changes a setting, and it moves the open conversation with it so
 * the two places cannot disagree about which engine is running. Rows that cannot run have no action at
 * all: there is nothing to choose, and offering the click anyway would make the status line the only
 * warning.
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import {
  anyEngineUsable,
  engineModelChoices,
  engineSettingsGroups,
  engineSettingsRows,
  type EngineModelChoice,
  type EngineSettingsRow
} from '../../shared/engine-settings'
import { engineById, newChatSelection } from '../../shared/engines'
import { engineLabel, modelLabel } from './engine-label'
import { EngineMark } from './engine-mark'
import { useShell } from './store'
import { useLanguage, useTranslate } from './use-i18n'
import {
  engineAboutSentence,
  engineGroupLabel,
  engineModelPickLabel,
  engineNeedsConfigNext
} from './copy/engine-settings'
import { engineDetailLabel, engineFailureSummary, engineReasonSentence, engineReasonSourceLabel } from './copy/engine-status'
import { ResetDefaultButton, useResetDefaults } from './settings-reset'

/**
 * How long a re-check may stay silent before the section says so.
 *
 * The probe has its own timeouts, but "no answer yet" and "an answer arrived and nothing changed" look
 * identical on screen, and after ten seconds a person assumes the button did nothing. Ten seconds is
 * the agent's own first retry delay for a failed CLI, so a slow-but-working probe has usually answered
 * by then.
 */
const STALE_AFTER_MS = 10_000

/** How often the waiting sentence updates its seconds while a re-check is in flight. */
const TICK_MS = 1_000

type Phase = 'idle' | 'done'

export function AgentEnginesSettingsView(): ReactElement {
  const t = useTranslate()
  const language = useLanguage()
  // The column says who spoke: our runners carry a code and get a sentence in this window's language,
  // a CLI carries its own words and they are printed untouched (milliseconds and all).
  const reasonOf = (row: { reason?: string; reasonCode?: Parameters<typeof engineReasonSentence>[0] }): string =>
    row.reasonCode !== undefined ? engineReasonSentence(row.reasonCode, language) : (row.reason ?? '')
  const failureSummaryOf = (row: EngineSettingsRow): string =>
    engineFailureSummary({ id: row.id, name: engineLabel(row.id, row.name, t), failure: row.failure, reason: row.reason }, language)
  const engines = useShell((state) => state.agent.engines)
  const unavailable = useShell((state) => state.agent.unavailableEngines)
  const running = useShell((state) => state.agent.status === 'running' || state.agent.status === 'starting')
  const settings = useShell((state) => state.settings)
  const setAgent = useShell((state) => state.setAgent)
  const setSettings = useShell((state) => state.setSettings)
  const { refresh, announce } = useResetDefaults()
  const engineModels = settings?.engineModels ?? {}
  const defaultEngine = settings?.defaultEngine ?? ''
  const rows = engineSettingsRows({ engines, unavailableEngines: unavailable })
  const groups = engineSettingsGroups(rows)
  const usable = anyEngineUsable(rows)
  const [using, setUsing] = useState<string | null>(null)
  const [useError, setUseError] = useState<string | null>(null)
  // Which model each engine is about to be switched to. Only what the person picked lives here: the
  // starting value is what a new chat would start with, computed below, so a settings file that moves
  // underneath this pane (a switch from the composer) does not leave a stale choice on screen.
  const [pickedModels, setPickedModels] = useState<Record<string, string>>({})
  const [phase, setPhase] = useState<Phase>('idle')
  const [elapsedMs, setElapsedMs] = useState<number | null>(null)
  const [inFlight, setInFlight] = useState(false)
  const [waitedMs, setWaitedMs] = useState(0)
  const startedAt = useRef(0)
  // Which call this component is waiting for. An answer is applied only if it belongs to the newest
  // one, so a superseded call cannot write its own duration over a later run's.
  const requestSeq = useRef(0)
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null)
  const mounted = useRef(true)

  // A timer that outlives the pane would set state on a component that is gone; the dialog closes on
  // Escape and nobody would ever see the sentence it produced.
  useEffect(
    () => () => {
      mounted.current = false
      if (ticker.current !== null) clearInterval(ticker.current)
      ticker.current = null
    },
    []
  )

  const recheck = (): void => {
    // One call at a time, and "in flight" means this request has not answered yet - it is not the
    // phase, because the section goes on waiting after it stops being silent at ten seconds. A second
    // click there used to start a second probe whose answer landed behind the first one's, and the
    // duration on screen then belonged to neither.
    const seq = requestSeq.current + 1
    requestSeq.current = seq
    setInFlight(true)
    setPhase('idle')
    setElapsedMs(null)
    setWaitedMs(0)
    startedAt.current = performance.now()
    if (ticker.current !== null) clearInterval(ticker.current)
    ticker.current = setInterval(() => {
      setWaitedMs(Math.round(performance.now() - startedAt.current))
    }, TICK_MS)
    void window.aster.agent
      .refreshEngines()
      .catch(() => null)
      .finally(() => {
        if (!mounted.current || seq !== requestSeq.current) return
        if (ticker.current !== null) clearInterval(ticker.current)
        ticker.current = null
        setWaitedMs(0)
        setElapsedMs(Math.round(performance.now() - startedAt.current))
        setInFlight(false)
        setPhase('done')
      })
  }

  // Ten seconds of silence is worth saying, but it is not an explanation: every reason in the list
  // belongs to the last answer, so quoting one of them here would present a different fact as the cause
  // of this wait. The rows below already quote their own reasons, verbatim.
  const waitedSeconds = Math.round(waitedMs / 1000)
  const waiting = inFlight && waitedMs >= STALE_AFTER_MS

  // What a click on this engine meant before the picker existed: the model a new chat would start with
  // on it - its last-used model when still offered, else its own default row, never another engine's.
  const startModel = (engineId: string): string =>
    newChatSelection(engines ?? [], engineId, engineModels, null)?.model ?? ''

  // The model the row is about to use: the person's pick while it is still offered, else the pair a
  // new chat would start with, else the engine's first row - so the picker can never hand `useEngine`
  // a model this engine no longer lists.
  const modelFor = (engineId: string, choices: readonly EngineModelChoice[]): string => {
    const wanted = pickedModels[engineId] ?? startModel(engineId)
    return choices.some((choice) => choice.id === wanted) ? wanted : (choices[0]?.id ?? '')
  }

  // One click does both halves of the same answer: the agent switches the open conversation, and the
  // main process records the engine and model as the global default pair once that switch has answered.
  // `model` is the one on screen, so Settings writes exactly what it showed.
  const useEngine = (engineId: string, model: string): void => {
    if (model === '') return
    setUsing(engineId)
    setUseError(null)
    void window.aster.agent
      .switchEngine({ engineId, model })
      .then((state) => {
        if (state) setAgent(state)
        refresh()
      })
      .catch((caught: unknown) => {
        if (mounted.current) setUseError(caught instanceof Error ? caught.message : String(caught))
      })
      .finally(() => {
        if (mounted.current) setUsing(null)
      })
  }

  const resetDefaultEngine = async (): Promise<void> => {
    try {
      const result = await window.aster.settings.resetKey('defaultEngine')
      if (result === null) return
      setSettings(result.settings)
      announce('settings.resetItemDone')
      refresh()
    } catch (caught: unknown) {
      if (mounted.current) setUseError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const renderRow = (row: EngineSettingsRow): ReactElement => {
    const name = engineLabel(row.id, row.name, t)
    const about = engineAboutSentence(row.id, language)
    const choices = engineModelChoices(engineById(engines ?? [], row.id), engineModels[row.id])
    const model = modelFor(row.id, choices)
    return (
      <li className="engine-settings-row" data-state={row.state} key={row.id}>
        <h4 className="engine-settings-head">
          <EngineMark engineId={row.id} />
          <span className="engine-settings-name">{engineLabel(row.id, row.name, t)}</span>
          <span className="engine-settings-state">{t(`settings.enginesState.${row.state}`)}</span>
          {row.version !== undefined ? <span className="engine-settings-meta">{row.version}</span> : null}
          {defaultEngine === row.id ? (
            <>
              <span className="engine-settings-default" title={t('settings.enginesDefaultHint')}>
                {t('settings.enginesDefault')}
              </span>
              <ResetDefaultButton disabled={running || using !== null} onReset={resetDefaultEngine} />
            </>
          ) : null}
        </h4>
        {about === null ? null : <p className="engine-settings-about">{about}</p>}
        {row.state === 'ready' ? (
          <div className="engine-settings-choose">
            <select
              aria-label={`${name} · ${engineModelPickLabel(language)}`}
              className="field-control engine-settings-model"
              onChange={(event) => {
                const next = event.target.value
                setPickedModels((current) => ({ ...current, [row.id]: next }))
              }}
              value={model}
            >
              {choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {modelLabel({ id: choice.id, name: choice.name }, choice.id, t)}
                  {choice.tag === 'default' ? ` · ${t('agent.engineDefaultTag')}` : ''}
                  {choice.tag === 'last' ? ` · ${t('agent.engineLastTag')}` : ''}
                </option>
              ))}
            </select>
            <button
              aria-label={`${t('settings.enginesUse')} · ${name}`}
              className="ghost engine-settings-use"
              disabled={running || using !== null || model === ''}
              onClick={() => useEngine(row.id, model)}
              type="button"
            >
              {t('settings.enginesUse')}
            </button>
          </div>
        ) : null}
        {reasonOf(row) !== '' ? (
          row.reasonCode !== undefined ? (
            <p className="engine-settings-reason" data-source="app">
              {reasonOf(row)}
            </p>
          ) : (
            <div className="engine-settings-failure">
              <p className="engine-settings-about">{failureSummaryOf(row)}</p>
              <details className="engine-settings-details">
                <summary>{engineDetailLabel(language)}</summary>
                <p className="engine-settings-reason" data-source={row.reasonCode !== undefined ? 'app' : 'engine'}>
                  <span className="engine-settings-reason-source">{engineReasonSourceLabel(language)}</span>
                  {reasonOf(row)}
                </p>
              </details>
            </div>
          )
        ) : null}
        {row.state === 'needs-config' ? (
          <p className="engine-settings-next">{engineNeedsConfigNext(language)}</p>
        ) : null}
      </li>
    )
  }

  return (
    <section aria-label={t('settings.enginesTitle')} data-settings-anchor="agent.engine" className="provider-section">
      <h3>{t('settings.enginesTitle')}</h3>
      <p className="settings-hint">{t('settings.enginesIntro')}</p>
      {groups.map((group) => (
        <div className="engine-settings-group" key={group.kind}>
          <h4 className="engine-settings-group-head">{engineGroupLabel(group.kind, language)}</h4>
          <ul className="engine-settings-list">{group.rows.map(renderRow)}</ul>
        </div>
      ))}
      {running ? <p className="settings-hint">{t('settings.enginesSwitchWhileRunning')}</p> : null}
      {useError !== null ? (
        <p className="settings-error" role="alert">
          {useError}
        </p>
      ) : null}
      {usable ? null : <p className="settings-status">{t('settings.enginesNone')}</p>}
      <div className="provider-actions">
        <button
          className="ghost"
          disabled={inFlight}
          onClick={recheck}
          title={t('settings.enginesRecheckHint')}
          type="button"
        >
          {inFlight ? t('settings.enginesRechecking') : t('settings.enginesRecheck')}
        </button>
        {phase === 'done' && elapsedMs !== null ? (
          <p className="settings-saved" role="status">
            {t('settings.enginesChecked', { ms: String(elapsedMs) })}
          </p>
        ) : null}
        {waiting ? (
          <p className="settings-error" role="alert">
            {t('settings.enginesStale', { seconds: String(waitedSeconds) })}
          </p>
        ) : null}
      </div>
    </section>
  )
}

/**
 * Settings › Agent › Engines: what Aster found, what each one can do, and one way to look again.
 *
 * The list is built by `engineSettingsRows` from the live catalog, so this component has no opinion
 * about which engines exist - it draws the four states the agent already decided and quotes the
 * agent's reason verbatim. That is deliberate: "not installed" and "installed but it will not run"
 * are two different sentences with two different fixes, and a settings page that rewords them into
 * one is how somebody reinstalls a CLI that was already there.
 *
 * One action only, and this is the only place that offers it. The provider section used to carry a
 * second 「重新检测引擎」 button beside the key field; it was removed rather than kept, for three
 * reasons that each stand alone: that section is about the key and the address, re-probing engines is
 * a different question; saving a provider already re-probes (`saveProvider` calls `agent.configure`),
 * so the button was redundant even for somebody who stayed on that pane; and two buttons doing one
 * thing on one screen teach a person to trust neither. Do not add it back.
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { anyEngineUsable, engineSettingsRows } from '../../shared/engine-settings'
import { engineLabel } from './engine-label'
import { useShell } from './store'
import { useTranslate } from './use-i18n'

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
  const engines = useShell((state) => state.agent.engines)
  const unavailable = useShell((state) => state.agent.unavailableEngines)
  const rows = engineSettingsRows({ engines, unavailableEngines: unavailable })
  const usable = anyEngineUsable(rows)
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

  return (
    <section aria-label={t('settings.enginesTitle')} className="provider-section">
      <h3>{t('settings.enginesTitle')}</h3>
      <p className="settings-hint">{t('settings.enginesIntro')}</p>
      <ul className="engine-settings-list">
        {rows.map((row) => (
          <li className="engine-settings-row" data-state={row.state} key={row.id}>
            <span className="engine-settings-name">{engineLabel(row.id, row.name, t)}</span>
            <span className="engine-settings-state">{t(`settings.enginesState.${row.state}`)}</span>
            {row.version !== undefined ? <span className="engine-settings-meta">{row.version}</span> : null}
            {row.reason !== undefined ? <p className="engine-settings-reason">{row.reason}</p> : null}
          </li>
        ))}
      </ul>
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

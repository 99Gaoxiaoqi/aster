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

type Phase = 'idle' | 'running' | 'done' | 'stale'

export function AgentEnginesSettingsView(): ReactElement {
  const t = useTranslate()
  const engines = useShell((state) => state.agent.engines)
  const unavailable = useShell((state) => state.agent.unavailableEngines)
  const rows = engineSettingsRows({ engines, unavailableEngines: unavailable })
  const usable = anyEngineUsable(rows)
  const [phase, setPhase] = useState<Phase>('idle')
  const [elapsedMs, setElapsedMs] = useState<number | null>(null)
  const startedAt = useRef(0)
  const staleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // A timer that outlives the pane would set state on a component that is gone; the dialog closes on
  // Escape and nobody would ever see the warning it produced.
  useEffect(
    () => () => {
      if (staleTimer.current !== null) clearTimeout(staleTimer.current)
    },
    []
  )

  const recheck = (): void => {
    // Disabled while in flight, so a double click is one run rather than two: the agent serialises
    // these calls on its message loop anyway, and a queue of identical probes would only make the
    // second answer look stale.
    setPhase('running')
    setElapsedMs(null)
    startedAt.current = performance.now()
    if (staleTimer.current !== null) clearTimeout(staleTimer.current)
    staleTimer.current = setTimeout(() => setPhase('stale'), STALE_AFTER_MS)
    void window.aster.agent
      .refreshEngines()
      .catch(() => null)
      .finally(() => {
        if (staleTimer.current !== null) clearTimeout(staleTimer.current)
        staleTimer.current = null
        setElapsedMs(Math.round(performance.now() - startedAt.current))
        // A late answer still replaces the warning: the point of the warning is that the screen was
        // out of date, and once the answer lands it is not.
        setPhase('done')
      })
  }

  // The first reason in the list is the one closest to actionable; with none, the sentence says only
  // that nothing changed, which is still better than a button that looks dead.
  const staleReason = rows.find((row) => row.reason !== undefined)?.reason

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
          disabled={phase === 'running'}
          onClick={recheck}
          title={t('settings.enginesRecheckHint')}
          type="button"
        >
          {phase === 'running' ? t('settings.enginesRechecking') : t('settings.enginesRecheck')}
        </button>
        {phase === 'done' && elapsedMs !== null ? (
          <p className="settings-saved" role="status">
            {t('settings.enginesChecked', { ms: String(elapsedMs) })}
          </p>
        ) : null}
        {phase === 'stale' ? (
          <p className="settings-error" role="alert">
            {staleReason === undefined
              ? t('settings.enginesStaleNoReason')
              : t('settings.enginesStale', { reason: staleReason })}
          </p>
        ) : null}
      </div>
    </section>
  )
}

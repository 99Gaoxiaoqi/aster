/**
 * First run: one question, then the shared import panel, and the browser is usable either way.
 *
 * This is the body of the shell: the mount point, the `firstRunDone` setting and the "an upgrade is not
 * a first run" rule are decided there, and this file fills in the steps.
 *
 * Two decisions, each of which has an obvious wrong version:
 *
 *   Skipping is a real answer, and the label says what pressing it does. The button reads 不再导入
 *   because answering records that the question has been answered and it will not appear again. The
 *   settings section (`ImportSettings`) is what makes the permanent answer recoverable.
 *
 *   The import itself is not re-implemented here. Welcome and Settings render the same `ImportPanel`;
 *   a wizard that offered fewer choices than the settings page would make the settings page the only
 *   place a cookie import exists, and the skip would silently be a narrower feature.
 *
 * Nothing is written to `%APPDATA%` here except the one flag. The import runs in the main process, where
 * the file access rules live.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'

import { shouldShowFirstRun } from './first-run-gate'
import { ImportPanel } from './import-panel'
import { useShell } from './store'
import { useTranslate } from './use-i18n'

type Step = 'ask' | 'choose'

const panel = {
  position: 'fixed',
  inset: '0',
  display: 'grid',
  placeItems: 'center',
  background: 'var(--backboard)',
  zIndex: 40
} as const

const card = {
  width: 'min(620px, calc(100% - 48px))',
  maxHeight: 'calc(100% - 48px)',
  overflowY: 'auto',
  background: 'var(--surface)',
  color: 'var(--ink)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-xl)',
  padding: '24px',
  boxShadow: 'var(--shadow-deep)'
} as const

const muted = { color: 'var(--ink-muted)', fontSize: 'calc(13px * var(--font-scale))', lineHeight: '1.5' } as const

export const FirstRunWizard = (): ReactElement | null => {
  const t = useTranslate()
  const [ready, setReady] = useState(false)
  const [needed, setNeeded] = useState(false)
  const [step, setStep] = useState<Step>('ask')
  const [error, setError] = useState<string | null>(null)
  const setFirstRunOpen = useShell((state) => state.setFirstRunOpen)

  // A DOM overlay drawn over the page's rectangle is painted under the native view, so the shell has
  // to know this wizard is up. One flag in the store, read by the same expression that hides the page
  // for the palette and the settings dialog - no second mechanism.
  useEffect(() => {
    setFirstRunOpen(ready && needed)
  }, [ready, needed, setFirstRunOpen])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        // The real bridge, through its real type: `settings.get()` answers with `firstRunDone`, and using
        // the declared shape is what makes a rename here a compile error instead of a silent `undefined`.
        const settings = await window.aster.settings.get()
        if (cancelled) return
        setNeeded(shouldShowFirstRun(settings.firstRunDone))
      } catch {
        // Not being able to read the flag is not permission to show a wizard: it would ask again every
        // launch, because the answer could not be recorded either.
        if (!cancelled) setNeeded(false)
      } finally {
        if (!cancelled) setReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  /**
   * Records the answer, and says whether the store kept it.
   *
   * Two callers need different things after this: skipping and finishing hide the wizard, while a finished
   * import has to keep the card up so the per-category result stays readable. What they share is the write,
   * and a failed write must leave the wizard up either way - hiding it would lose the answer as well.
   */
  const recordAnswer = useCallback(async (): Promise<boolean> => {
    try {
      const stored = await window.aster.firstRun.done()
      if (!stored) {
        setError(t('import.recordFailed'))
        return false
      }
      return true
    } catch {
      // A failed write means the wizard returns next launch. Better than hiding it and losing the answer.
      setError(t('import.recordFailed'))
      return false
    }
  }, [t])

  /** Answers the question whether the person finishes or skips: "asked and declined" is still an answer. */
  const finish = useCallback(async () => {
    if (await recordAnswer()) setNeeded(false)
  }, [recordAnswer])

  /**
   * A finished import is an answer. The question was "bring your data over?", and the person did it, so the
   * flag is written now and the next launch does not ask again - no second press of 开始使用 needed.
   *
   * The card deliberately stays up: the run's per-category result is the point of the run, and closing on
   * success would hide it. 开始使用 only hides the card, and writing the same answer twice costs nothing.
   * Failure, a refusal and "nothing selected" never reach here: `onImported` fires only for a run that came
   * back done.
   */
  const imported = useCallback(() => {
    void recordAnswer()
  }, [recordAnswer])

  if (!ready || !needed) return null

  return (
    <div style={panel} role="dialog" aria-modal="true" aria-label={t('import.dialogLabel')}>
      <div style={card}>
        {step === 'ask' ? (
          <>
            <h2 style={{ margin: '0 0 8px', fontSize: 'calc(15px * var(--font-scale))', letterSpacing: '-.02em' }}>{t('import.askTitle')}</h2>
            <p style={muted}>{t('import.askBody')}</p>
            <div style={{ display: 'flex', gap: '8px', marginTop: '16px' }}>
              <button className="primary" type="button" onClick={() => setStep('choose')}>
                {t('import.start')}
              </button>
              <button className="ghost" type="button" onClick={() => void finish()}>
                {t('import.decline')}
              </button>
            </div>
          </>
        ) : null}

        {step === 'choose' ? (
          <>
            <h2 style={{ margin: '0 0 8px', fontSize: 'calc(15px * var(--font-scale))', letterSpacing: '-.02em' }}>{t('import.chooseTitle')}</h2>
            <p style={muted}>{t('import.chooseBody')}</p>
            <div style={{ marginTop: '16px' }}>
              <ImportPanel
                onImported={imported}
                finish={{ label: t('import.finish'), onClick: () => void finish() }}
              />
            </div>
          </>
        ) : null}

        {error === null ? null : <p style={{ ...muted, color: 'var(--danger-text)' }}>{error}</p>}
      </div>
    </div>
  )
}

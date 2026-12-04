/**
 * First run: three steps, skippable, and the browser is usable either way.
 *
 * This is the body of the shell Cindy landed: the mount point, the `firstRunDone` setting and the "an
 * upgrade is not a first run" rule are decided there, and this file fills in the steps.
 *
 * Three decisions, each of which has an obvious wrong version:
 *
 *   Skipping is a real answer, on every step, and the label says what pressing it does. The button reads
 *   不再导入 ("no longer import") because answering records that the question has been answered and it will not
 *   appear again. "跳过" would read as "not this time" while doing "never again" - the user asks for the first and
 *   gets the second. The settings section in import-settings.tsx is what makes the permanent answer recoverable.
 *
 *   The import is described before it runs and summarised after, with counts. "导入完成" with no numbers
 *   is indistinguishable from "found nothing", and the whole point of the three empty reasons is that the
 *   person can tell what happened.
 *
 *   Nothing is written to `%APPDATA%` here except the one flag. The wizard decides; the import runs in the
 *   main process, where the file access rules live.
 *
 * The import API is read through a narrow local type rather than `window.aster.import`, because the preload
 * contract is owned elsewhere and may land after this file: when it is absent the wizard says so instead of
 * crashing, and no cast is needed once the real API is added.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'

import type { AsterApi } from './bridge'
import { shouldShowFirstRun } from './first-run-gate'
import { useShell } from './store'
import { useTranslate } from './use-i18n'

type BrowserKind = 'chrome' | 'edge'

/**
 * The bridge's own type, not a copy.
 *
 * A local `interface ImportApi` was how this file once described a bridge that did not exist, and a cast then
 * hid the difference from typecheck. Taking the shape from `AsterApi` means a rename in `bridge.ts` is a
 * compile error here on the next run.
 */
type ImportApi = AsterApi['import']

const importApi = (): ImportApi | undefined => {
  // The type says the methods exist; an older preload in a packaged build may not have them yet, so the check
  // stays. It is a runtime guard, not a substitute for the type.
  const candidate = window.aster.import as Partial<ImportApi> | undefined
  if (!candidate || typeof candidate.scan !== 'function' || typeof candidate.apply !== 'function') return undefined
  return candidate as ImportApi
}

type Step = 'ask' | 'choose' | 'done'

interface Outcome {
  readonly added: number
  readonly skipped: number
  readonly problems: readonly string[]
}

const panel = {
  position: 'fixed',
  inset: '0',
  display: 'grid',
  placeItems: 'center',
  background: 'var(--backboard)',
  zIndex: 40
} as const

const card = {
  width: 'min(560px, calc(100% - 48px))',
  background: 'var(--surface)',
  color: 'var(--ink)',
  border: '1px solid var(--border)',
  borderRadius: '10px',
  padding: '22px 24px',
  boxShadow: '0 12px 40px var(--shadow-deep)'
} as const

const muted = { color: 'var(--ink-muted)', fontSize: '13px', lineHeight: '1.5' } as const


export const FirstRunWizard = (): ReactElement | null => {
  const t = useTranslate()
  const [ready, setReady] = useState(false)
  const [needed, setNeeded] = useState(false)
  const [step, setStep] = useState<Step>('ask')
  const [browser, setBrowser] = useState<BrowserKind>('chrome')
  const [files, setFiles] = useState<string[]>([])
  const [found, setFound] = useState<Array<{ path: string; bookmarkCount: number }>>([])
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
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
        // The real bridge, through its real type: `settings.get()` answers with `firstRunDone`, and using the
        // declared shape is what makes a rename here a compile error instead of a silent `undefined`.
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

  /** Answers the question whether the person finishes or skips: "asked and declined" is still an answer. */
  const finish = useCallback(async () => {
    try {
      const stored = await window.aster.firstRun.done()
      if (!stored) {
        setError(t('import.recordFailed'))
        return
      }
    } catch {
      // A failed write means the wizard returns next launch. Better than hiding it and losing the answer.
      setError(t('import.recordFailed'))
      return
    }
    setNeeded(false)
  }, [])

  const scan = useCallback(async () => {
    const api = importApi()
    if (!api) {
      setError(t('import.notReady'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await api.scan(browser)
      const readable = result.profiles.filter((profile) => profile.readable)
      setFound(readable.map((profile) => ({ path: profile.path, bookmarkCount: profile.bookmarkCount })))
      setFiles(readable.map((profile) => profile.path))
      if (readable.length === 0) {
        setError(
          result.profiles.length === 0
            ? t('import.notFound', { browser: browser === 'chrome' ? 'Chrome' : 'Edge' })
            : t('import.unreadable')
        )
      }
    } catch {
      setError(t('import.scanFailed'))
    } finally {
      setBusy(false)
    }
  }, [browser])

  const apply = useCallback(async () => {
    const api = importApi()
    if (!api) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.apply({ files })
      setOutcome({ added: result.added, skipped: result.skipped, problems: result.problems })
      setStep('done')
    } catch {
      setError(t('import.applyFailed'))
    } finally {
      setBusy(false)
    }
  }, [files])

  if (!ready || !needed) return null

  return (
    <div style={panel} role="dialog" aria-modal="true" aria-label={t('import.dialogLabel')}>
      <div style={card}>
        {step === 'ask' ? (
          <>
            <h2 style={{ margin: '0 0 8px', fontSize: '18px' }}>{t('import.askTitle')}</h2>
            <p style={muted}>
              {t('import.askBody')}
            </p>
            <div style={{ display: 'flex', gap: '10px', marginTop: '18px' }}>
              <button type="button" onClick={() => setStep('choose')}>
                {t('import.start')}
              </button>
              <button type="button" onClick={() => void finish()}>
                {t('import.decline')}
              </button>
            </div>
          </>
        ) : null}

        {step === 'choose' ? (
          <>
            <h2 style={{ margin: '0 0 8px', fontSize: '18px' }}>{t('import.chooseTitle')}</h2>
            <div style={{ display: 'flex', gap: '10px', margin: '10px 0' }}>
              {(['chrome', 'edge'] as const).map((kind) => (
                <label key={kind} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <input
                    type="radio"
                    name="browser"
                    checked={browser === kind}
                    onChange={() => {
                      setBrowser(kind)
                      setFound([])
                      setFiles([])
                      setError(null)
                    }}
                  />
                  {kind === 'chrome' ? 'Chrome' : 'Edge'}
                </label>
              ))}
            </div>
            <p style={muted}>{t('import.chooseBody')}</p>
            <div style={{ display: 'flex', gap: '10px', marginTop: '14px' }}>
              <button type="button" onClick={() => void scan()} disabled={busy}>
                {t('import.scan')}
              </button>
              <button type="button" onClick={() => void apply()} disabled={busy || files.length === 0}>
                {t('import.applyCount', { count: files.length })}
              </button>
              <button type="button" onClick={() => void finish()}>
                {t('import.decline')}
              </button>
            </div>
            {found.length > 0 ? (
              <ul style={{ ...muted, marginTop: '12px', paddingLeft: '18px' }}>
                {found.map((profile) => (
                  <li key={profile.path}>
                    {t('import.profileRow', { path: profile.path.split('\\').slice(-3).join('\\'), count: profile.bookmarkCount })}
                  </li>
                ))}
              </ul>
            ) : null}
            {error === null ? null : <p style={{ ...muted, color: 'var(--danger-text)' }}>{error}</p>}
          </>
        ) : null}

        {step === 'done' ? (
          <>
            <h2 style={{ margin: '0 0 8px', fontSize: '18px' }}>{t('import.doneTitle')}</h2>
            <p style={muted}>
              {t('import.doneCounts', { added: outcome?.added ?? 0, skipped: outcome?.skipped ?? 0 })}
            </p>
            {outcome !== null && outcome.problems.length > 0 ? (
              <p style={muted}>{t('import.problems', { count: outcome.problems.length })}</p>
            ) : null}
            <button type="button" style={{ marginTop: '16px' }} onClick={() => void finish()}>
              {t('import.finish')}
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}

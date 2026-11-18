import { useCallback, useState } from 'react'
import type { ReactElement } from 'react'

import { useTranslate } from './use-i18n'

/**
 * Importing bookmarks from another browser, on the settings page.
 *
 * This block exists because of where the feature started: the first-run wizard. A wizard can be skipped, and
 * skipping it marks first-run as answered, so a feature whose only door is in the wizard becomes unreachable for
 * anyone who skipped. The rule the team landed on is that a surface shown once has to answer "where does this go
 * after they skip it" - and the answer here is a second door, not a better sentence.
 *
 * Counts are what the library actually took, never what the scan planned: if the store refuses a bookmark, the
 * number on screen has to drop, or the screen is describing an intention instead of a result.
 */
type Browser = 'chrome' | 'edge'

type Found = { path: string; bookmarkCount: number }

type Outcome = { added: number; skipped: number; problems: string[] }

type HistoryResult = { status: string; added: number; skipped: number; problems: string[]; message: string }

type ImportApi = {
  scan: (browser: Browser) => Promise<{ profiles: Array<{ path: string; readable: boolean; bookmarkCount: number }> }>
  apply: (choice: { files: string[] }) => Promise<Outcome>
  history: (choice?: { browser?: Browser }) => Promise<HistoryResult>
}

function importApi(): ImportApi | null {
  const candidate = (window as unknown as { aster?: { import?: ImportApi } }).aster?.import
  return candidate && typeof candidate.scan === 'function' && typeof candidate.apply === 'function' ? candidate : null
}

export function ImportSettings(): ReactElement {
  const t = useTranslate()
  const [browser, setBrowser] = useState<Browser>('chrome')
  const [found, setFound] = useState<Found[]>([])
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState<HistoryResult | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)

  const api = importApi()

  const scan = useCallback(async () => {
    if (!api) {
      setError(t('import.notReady'))
      return
    }
    setBusy(true)
    setError(null)
    setOutcome(null)
    try {
      const result = await api.scan(browser)
      const readable = result.profiles.filter((profile) => profile.readable)
      setFound(readable.map((profile) => ({ path: profile.path, bookmarkCount: profile.bookmarkCount })))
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
  }, [api, browser])

  const apply = useCallback(async () => {
    if (!api) return
    setBusy(true)
    setError(null)
    try {
      setOutcome(await api.apply({ files: found.map((entry) => entry.path) }))
    } catch {
      setError(t('import.applyFailed'))
    } finally {
      setBusy(false)
    }
  }, [api, found])

  const importHistory = useCallback(async () => {
    // History goes to its own file, so this does not share the bookmark pair's state: a failed history import
    // must not clear the bookmark list the person is looking at, or the two failures would look like one.
    if (!api) return
    setBusy(true)
    setHistoryError(null)
    setHistory(null)
    try {
      const result = await api.history({ browser })
      setHistory(result)
    } catch (error) {
      setHistoryError(t('import.history.failed', { detail: (error as Error).message }))
    } finally {
      setBusy(false)
    }
  }, [api, browser])

  const planned = found.reduce((total, entry) => total + entry.bookmarkCount, 0)

  return (
    <section style={{ display: 'grid', gap: 10, paddingTop: 18, borderTop: '1px solid var(--line)' }}>
      <h3 style={{ margin: 0, fontSize: 14 }}>{t('import.section')}</h3>
      <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
        {t('import.sectionBody')}
      </p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select
          value={browser}
          onChange={(event) => setBrowser(event.target.value as Browser)}
          disabled={busy}
          style={{ fontSize: 12, padding: '4px 6px' }}
        >
          <option value="chrome">Chrome</option>
          <option value="edge">Edge</option>
        </select>
        <button type="button" onClick={() => void scan()} disabled={busy}>
          {t('import.scanButton')}
        </button>
        <button type="button" onClick={() => void apply()} disabled={busy || found.length === 0}>
          {t('import.applyPlanned', { count: planned })}
        </button>
      </div>
      {error ? <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)' }}>{error}</p> : null}
      <div style={{ display: 'grid', gap: 8, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
        <h4 style={{ margin: 0, fontSize: 13 }}>{t('import.history.title')}</h4>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
          {t('import.history.hint')}
        </p>
        <div>
          <button type="button" onClick={() => void importHistory()} disabled={busy}>
            {t('import.history.button', { browser: browser === 'chrome' ? 'Chrome' : 'Edge' })}
          </button>
        </div>
        {history ? (
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)' }}>
            {history.message}
            {history.problems.length > 0 ? ` · ${history.problems.join(' · ')}` : ''}
          </p>
        ) : null}
        {historyError ? <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)' }}>{historyError}</p> : null}
      </div>
      {outcome ? (
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)' }}>
          {/* `outcome` cannot be null in this branch, so no `??` here - the `first-run` wizard needs one because its
              outcome starts as null, and the difference should not read as a missing guard. */}
          {t('import.doneCounts', { added: outcome.added, skipped: outcome.skipped })}
          {outcome.problems.length > 0 ? t('import.resultProblems', { count: outcome.problems.length }) : ''}
        </p>
      ) : null}
    </section>
  )
}
/**
 * The import surface, shared by Welcome and Settings.
 *
 * One component, because the two doors must offer the same thing: skipping Welcome marks the question
 * answered, so the settings page is where the feature lives afterwards; two copies would drift, and the
 * second copy is the one nobody updates. Welcome wraps this in its own card; Settings drops it into a
 * section.
 *
 * What the person chooses is the same on both: a browser, one or more of its profiles, and which of the
 * five kinds of data to bring. Counts are shown before the run (a preview, read in the worker) and after,
 * per category, with what was added, skipped and failed - a single "done" cannot tell "nothing there"
 * from "cookies failed".
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'

import {
  IMPORT_CATEGORIES,
  type ImportCategory,
  type ImportPreviewCounts,
  type ImportRunResult,
  type ImportSourceId,
  type ImportSourceInfo
} from '../../shared/import'
import { useLanguage, useTranslate } from './use-i18n'
import { previewBusyLabel, previewOutcome, unreadableSentence, unreadableSentenceEn } from './copy/import-preview'

type Busy = 'idle' | 'sources' | 'preview' | 'run'

const ALL_CATEGORIES: readonly ImportCategory[] = IMPORT_CATEGORIES

const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
const small: React.CSSProperties = { margin: 0, fontSize: 'calc(12px * var(--font-scale))', color: 'var(--ink-muted)', lineHeight: 1.6 }
const choice: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', fontSize: 'calc(12px * var(--font-scale))' }
const list: React.CSSProperties = { margin: 0, paddingLeft: 16, fontSize: 'calc(12px * var(--font-scale))', color: 'var(--ink-muted)', lineHeight: 1.7 }

const categoryCount = (counts: ImportPreviewCounts, category: ImportCategory): number => {
  if (category === 'cookies') return counts.cookies ?? 0
  if (category === 'bookmarks') return counts.bookmarks ?? 0
  if (category === 'history') return counts.history ?? 0
  if (category === 'tabs') return counts.tabs ?? 0
  return counts.extensions ?? 0
}

export interface ImportPanelProps {
  /** Called after a run that finished, with what it brought. Welcome uses it to close itself. */
  onImported?: (result: ImportRunResult) => void
  /** A label for the dismiss/finish button; absent means no such button (Settings). */
  finish?: { label: string; onClick: () => void }
}

export function ImportPanel({ onImported, finish }: ImportPanelProps): ReactElement {
  const t = useTranslate()
  const [sources, setSources] = useState<ImportSourceInfo[]>([])
  const [sourceId, setSourceId] = useState<ImportSourceId | null>(null)
  const [selectedProfiles, setSelectedProfiles] = useState<Set<string>>(new Set())
  const [categories, setCategories] = useState<Set<ImportCategory>>(new Set(ALL_CATEGORIES))
  const [previews, setPreviews] = useState<Record<string, ImportPreviewCounts>>({})
  // Per profile, so a row can say "could not read it" instead of "nothing to import". The flat list the
  // panel renders below is derived from this, not kept as a second copy.
  const [previewIssues, setPreviewIssues] = useState<Record<string, string[]>>({})
  const [result, setResult] = useState<ImportRunResult | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>('sources')

  const api = window.aster.import

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const found = await api.sources()
        if (cancelled) return
        setSources(found)
        const first = found[0]
        if (first !== undefined && first.profiles.length > 0) {
          setSourceId(first.id)
          setSelectedProfiles(new Set([first.profiles[0]?.dir ?? '']))
        }
      } catch {
        if (!cancelled) setNotice(t('import.sourcesFailed'))
      } finally {
        if (!cancelled) setBusy('idle')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [api, t])

  const source = useMemo(
    () => sources.find((candidate) => candidate.id === sourceId) ?? null,
    [sources, sourceId]
  )

  const selectSource = useCallback(
    (next: ImportSourceInfo) => {
      setSourceId(next.id)
      setSelectedProfiles(new Set(next.profiles[0] === undefined ? [] : [next.profiles[0].dir]))
      setPreviews({})
      setPreviewIssues({})
      setResult(null)
      setNotice(null)
    },
    []
  )

  const toggleProfile = useCallback((dir: string) => {
    setSelectedProfiles((current) => {
      const next = new Set(current)
      if (next.has(dir)) next.delete(dir)
      else next.add(dir)
      return next
    })
  }, [])

  const toggleCategory = useCallback((category: ImportCategory) => {
    setCategories((current) => {
      const next = new Set(current)
      if (next.has(category)) next.delete(category)
      else next.add(category)
      return next
    })
  }, [])

  const preview = useCallback(async () => {
    if (source === null || selectedProfiles.size === 0) return
    setBusy('preview')
    setNotice(null)
    setPreviewIssues({})
    const gathered: Record<string, ImportPreviewCounts> = {}
    const issues: Record<string, string[]> = {}
    try {
      for (const dir of selectedProfiles) {
        try {
          const answer = await api.preview({ sourceId: source.id, profileDir: dir })
          if (answer === null) {
            issues[dir] = [t('import.previewUnavailable')]
            continue
          }
          gathered[dir] = answer.counts
          if (answer.problems.length > 0) issues[dir] = answer.problems
        } catch (error) {
          issues[dir] = [(error as Error).message]
        }
      }
      setPreviews(gathered)
      setPreviewIssues(issues)
    } finally {
      setBusy('idle')
    }
  }, [api, selectedProfiles, source, t])

  const run = useCallback(async () => {
    if (source === null || selectedProfiles.size === 0 || categories.size === 0) return
    setBusy('run')
    setNotice(null)
    setResult(null)
    try {
      const answer = await api.run({
        sourceId: source.id,
        profiles: source.profiles
          .filter((profile) => selectedProfiles.has(profile.dir))
          .map((profile) => ({
            profileDir: profile.dir,
            profileName: profile.name,
            categories: [...categories]
          }))
      })
      if (answer.status === 'busy') setNotice(answer.message)
      else if (answer.status === 'refused') setNotice(answer.message)
      else {
        setResult(answer.result)
        onImported?.(answer.result)
      }
    } catch (error) {
      setNotice(t('import.runFailed', { detail: (error as Error).message }))
    } finally {
      setBusy('idle')
    }
  }, [api, categories, onImported, selectedProfiles, source, t])

  const language = useLanguage()
  const flatIssues = useMemo(
    () => Object.entries(previewIssues).flatMap(([dir, list]) => list.map((problem) => `${dir}: ${problem}`)),
    [previewIssues]
  )
  const planned = useMemo(() => {
    if (Object.keys(previews).length === 0) return null
    let total = 0
    for (const counts of Object.values(previews)) {
      for (const category of categories) total += categoryCount(counts, category)
    }
    return total
  }, [categories, previews])

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {busy === 'sources' ? (
        <p className="settings-loading" role="status">
          <span className="settings-spinner" aria-hidden="true" />
          <span>{t('import.readingSources')}</span>
        </p>
      ) : null}
      {busy === 'idle' && sources.length === 0 ? <p style={small}>{t('import.sourcesEmpty')}</p> : null}

      {sources.length > 0 ? (
        <div style={row}>
          {sources.map((candidate) => (
            <label key={candidate.id} style={choice}>
              <input
                type="radio"
                name="import-source"
                checked={sourceId === candidate.id}
                disabled={busy !== 'idle'}
                onChange={() => selectSource(candidate)}
              />
              {candidate.name}
            </label>
          ))}
        </div>
      ) : null}

      {source !== null ? (
        <>
          <p style={small}>
            {source.running ? t('import.sourceRunning') : t('import.sourceClosed')}
          </p>
          <div style={{ display: 'grid', gap: 4 }}>
            <span style={{ fontSize: 'calc(12px * var(--font-scale))' }}>{t('import.profiles')}</span>
            {source.profiles.map((profile) => (
              <label key={profile.dir} style={choice}>
                <input
                  type="checkbox"
                  checked={selectedProfiles.has(profile.dir)}
                  disabled={busy !== 'idle'}
                  onChange={() => toggleProfile(profile.dir)}
                />
                {profile.name}
                <span style={{ color: 'var(--ink-muted)' }}>{profile.dir}</span>
              </label>
            ))}
          </div>
          <div style={{ display: 'grid', gap: 4 }}>
            <span style={{ fontSize: 'calc(12px * var(--font-scale))' }}>{t('import.categories')}</span>
            <div style={row}>
              {ALL_CATEGORIES.map((category) => (
                <label key={category} style={choice}>
                  <input
                    type="checkbox"
                    checked={categories.has(category)}
                    disabled={busy !== 'idle'}
                    onChange={() => toggleCategory(category)}
                  />
                  {t(`import.category.${category}`)}
                </label>
              ))}
            </div>
          </div>
          <div style={row}>
            <button
              className="ghost"
              type="button"
              onClick={() => void preview()}
              disabled={busy !== 'idle' || selectedProfiles.size === 0}
            >
              {t('import.previewButton')}
            </button>
            <button
              className="primary"
              type="button"
              onClick={() => void run()}
              disabled={busy !== 'idle' || selectedProfiles.size === 0 || categories.size === 0}
            >
              {busy === 'run' ? t('import.running') : busy === 'preview' ? previewBusyLabel(language) : t('import.runButton')}
            </button>
          </div>
          {planned !== null ? <p style={small}>{t('import.previewTotal', { count: planned })}</p> : null}
          {Object.entries(previews).map(([dir, counts]) => {
            const profile = source.profiles.find((candidate) => candidate.dir === dir)
            const parts = ALL_CATEGORIES.filter((category) => categoryCount(counts, category) > 0).map(
              (category) =>
                category === 'cookies'
                  ? `${t(`import.category.${category}`)} ${categoryCount(counts, category)} ${t('import.sites')}`
                  : `${t(`import.category.${category}`)} ${categoryCount(counts, category)}`
            )
            // Three facts, three sentences: counted / empty / could not be read. The third one used to be
            // rendered as the second, which is the whole of #48.
            const outcome = previewOutcome(previewIssues[dir] ?? [], parts.length > 0)
            const unreadable = language === 'zh-CN' ? unreadableSentence(previewIssues[dir] ?? []) : unreadableSentenceEn(previewIssues[dir] ?? [])
            return (
              <p key={dir} style={small}>
                {profile?.name ?? dir}:{' '}
                {outcome === 'unreadable'
                  ? unreadable
                  : outcome === 'empty'
                    ? t('import.previewNothing')
                    : parts.join(' · ')}
                {counts.appBoundCookies !== undefined
                  ? ` · ${t('import.previewAppBound', { count: counts.appBoundCookies })}`
                  : ''}
              </p>
            )
          })}
          {flatIssues.length > 0 ? (
            <ul style={list}>
              {flatIssues.slice(0, 6).map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}

      {finish !== undefined ? (
        <div style={row}>
          <button className="primary" type="button" onClick={finish.onClick} disabled={busy === 'run'}>
            {finish.label}
          </button>
        </div>
      ) : null}

      {notice !== null ? <p style={{ ...small, color: 'var(--danger-text)' }}>{notice}</p> : null}

      {result !== null ? (
        <div style={{ display: 'grid', gap: 8, paddingTop: 12, borderTop: '1px solid var(--separator)' }}>
          <span style={{ fontSize: 'calc(13px * var(--font-scale))' }}>{t('import.resultTitle')}</span>
          {result.profiles.map((profile) => (
            <div key={`${profile.sourceDir}-${profile.targetProfileId}`} style={{ display: 'grid', gap: 4 }}>
              <span style={{ fontSize: 'calc(12px * var(--font-scale))' }}>
                {profile.sourceDir} → {profile.targetProfileName}
              </span>
              {profile.results.map((entry) => (
                <div key={entry.category} style={{ display: 'grid', gap: 4 }}>
                  <span style={small}>
                    {t(`import.category.${entry.category}`)} · {t(`import.status.${entry.status}`)} ·{' '}
                    {t('import.resultCounts', {
                      imported: entry.imported,
                      skipped: entry.skipped,
                      failed: entry.failed
                    })}
                  </span>
                  {entry.message !== undefined ? <span style={small}>{entry.message}</span> : null}
                  {entry.problems !== undefined && entry.problems.length > 0 ? (
                    <ul style={list}>
                      {entry.problems.map((problem) => (
                        <li key={problem}>{problem}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The behaviour block on the settings page: the three tidying rules and the route table.
 *
 * Same two rules as the adblock block, and for the same reason:
 *
 *   1. Show what was read. Every channel returns the whole state and the answer overwrites local
 *      state unconditionally - an optimistic toggle that disagrees with the file is how a switch ends
 *      up looking on while the setting is off.
 *   2. Do not claim an effect the feature cannot have. The tidying rules rewrite a title or a
 *      filename at the moment it is created; nothing retroactive happens, and the copy says so
 *      rather than implying the list is being cleaned as you watch.
 *
 * The route table is edited as text - one rule per line, `pattern -> kind[:target]` - because a form
 * with four fields per rule is a lot of scaffolding for something people write by hand. The parser is
 * here rather than in main so a bad line is refused before it is sent.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useLanguage, useTranslate } from './use-i18n'
import { settingsB7Copy } from './copy/settings-b7'
import { idleCleanupDefaultNote } from './copy/stability'
import { Toggle, SavedNotice } from './setting-controls'
import { ResetDefaultButton, useResetDefaults } from './settings-reset'

import { formatRouteLine, parseRouteLine, type RouteLineError, type RouteRule } from './route-lines'

interface BehaviourState {
  openLinksInQuickLook: boolean
  tidyTabTitles: boolean
  tidyDownloadNames: boolean
  warnBeforeQuit: boolean
  cleanAfterMinutes: number
  routes: RouteRule[]
  newWindowTarget: 'little' | 'tab'
}

export function BehaviourSettings(): ReactElement {
  const t = useTranslate()
  const language = useLanguage()
  const copy = settingsB7Copy(language)
  const { isDefault, refresh, announce } = useResetDefaults()
  const [values, setValues] = useState<BehaviourState | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState(0)

  const adopt = useCallback((next: unknown) => {
    if (next === null || typeof next !== 'object') return
    const state = next as BehaviourState
    setValues({
      openLinksInQuickLook: state.openLinksInQuickLook === true,
      tidyTabTitles: state.tidyTabTitles === true,
      tidyDownloadNames: state.tidyDownloadNames === true,
      warnBeforeQuit: state.warnBeforeQuit !== false,
      cleanAfterMinutes: typeof state.cleanAfterMinutes === 'number' ? state.cleanAfterMinutes : 30,
      routes: Array.isArray(state.routes) ? state.routes : [],
      newWindowTarget: state.newWindowTarget === 'tab' ? 'tab' : 'little'
    })
    setDraft((state.routes ?? []).map(formatRouteLine).join('\n'))
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.aster.behaviour
      .read()
      .then((next) => {
        if (!cancelled) adopt(next)
      })
      .catch(() => {
        if (!cancelled) setError(t('behaviour.readFailed'))
      })
    return () => {
      cancelled = true
    }
  }, [adopt])

  const write = async (patch: Partial<BehaviourState>) => {
    try {
      const next = await window.aster.behaviour.write(patch as Record<string, unknown>)
      adopt(next)
      setError(null)
      setSavedAt(Date.now())
      refresh()
    } catch {
      setError(t('behaviour.saveFailed'))
    }
  }

  const resetKey = async (key: string) => {
    try {
      const result = await window.aster.settings.resetKey(key)
      if (result === null) return
      adopt(result.behaviour)
      setError(null)
      setSavedAt(Date.now())
      announce('settings.resetItemDone')
      refresh()
    } catch {
      setError(t('behaviour.saveFailed'))
    }
  }

  if (values === null) return <p className="settings-status">{error ?? t('behaviour.reading')}</p>

  /**
   * A switch, not `t('route.error.' + code)`: a computed key is invisible to the catalog gate, so a
   * typo would ship as a marker nobody tested for. Every branch names its key literally.
   */
  const describeRouteError = (problem: RouteLineError): string => {
    switch (problem.code) {
      case 'missingArrow':
        return t('route.missingArrow', { line: problem.line })
      case 'emptyPattern':
        return t('route.emptyPattern')
      case 'emptyRewriteTarget':
        return t('route.emptyRewriteTarget')
      case 'unknownTarget':
        return t('route.unknownTarget', { received: problem.received })
    }
  }

  const applyRoutes = () => {
    const rules: BehaviourState['routes'] = []
    for (const [index, line] of draft.split('\n').entries()) {
      const parsed = parseRouteLine(line)
      if (parsed.error !== undefined) {
        // Refused before it is sent: a rule that silently does not exist looks exactly like a rule
        // that never matched.
        setError(t('behaviour.lineError', { line: index + 1, error: describeRouteError(parsed.error) }))
        return
      }
      if (parsed.rule !== undefined) rules.push(parsed.rule)
    }
    setError(null)
    void write({ routes: rules })
  }

  return (
    <div>
      <h3>{t('behaviour.title')}</h3>

      <div className="field">
        <span title={t('behaviour.quickLookLinksHint')}>{t('behaviour.quickLookLinks')}</span>
        <Toggle
          checked={values.openLinksInQuickLook}
          label={t('behaviour.quickLookLinks')}
          onChange={(on) => void write({ openLinksInQuickLook: on })}
        />
        {!isDefault('behaviour.openLinksInQuickLook', values.openLinksInQuickLook) ? (
          <ResetDefaultButton onReset={() => resetKey('behaviour.openLinksInQuickLook')} />
        ) : null}
      </div>

      <div className="field">
        <span title={t('behaviour.tidyTitlesHint')}>{t('behaviour.tidyTitles')}</span>
        <Toggle
          checked={values.tidyTabTitles}
          label={t('behaviour.tidyTitles')}
          onChange={(on) => void write({ tidyTabTitles: on })}
        />
        {!isDefault('behaviour.tidyTabTitles', values.tidyTabTitles) ? (
          <ResetDefaultButton onReset={() => resetKey('behaviour.tidyTabTitles')} />
        ) : null}
      </div>

      <div className="field">
        <span title={t('behaviour.tidyDownloadsHint')}>{t('behaviour.tidyDownloads')}</span>
        <Toggle
          checked={values.tidyDownloadNames}
          label={t('behaviour.tidyDownloads')}
          onChange={(on) => void write({ tidyDownloadNames: on })}
        />
        {!isDefault('behaviour.tidyDownloadNames', values.tidyDownloadNames) ? (
          <ResetDefaultButton onReset={() => resetKey('behaviour.tidyDownloadNames')} />
        ) : null}
      </div>

      <div className="field">
        <span title={t('behaviour.warnQuitHint')}>{t('behaviour.warnQuit')}</span>
        <Toggle
          checked={values.warnBeforeQuit}
          label={t('behaviour.warnQuit')}
          onChange={(on) => void write({ warnBeforeQuit: on })}
        />
        {!isDefault('behaviour.warnBeforeQuit', values.warnBeforeQuit) ? (
          <ResetDefaultButton onReset={() => resetKey('behaviour.warnBeforeQuit')} />
        ) : null}
      </div>

      <div className="field">
        <span title={t('behaviour.idleCleanupHint')}>{t('behaviour.idleCleanup')}</span>
        <select
          aria-label={t('behaviour.idleCleanup')}
          onChange={(event) => void write({ cleanAfterMinutes: Number(event.target.value) })}
          value={String(values.cleanAfterMinutes)}
        >
          <option value="0">{t('behaviour.never')}</option>
          <option value="30">{t('behaviour.minutes', { count: 30 })}</option>
          <option value="60">{t('behaviour.hours', { count: 1 })}</option>
          <option value="180">{t('behaviour.hours', { count: 3 })}</option>
        </select>
        {!isDefault('behaviour.cleanAfterMinutes', values.cleanAfterMinutes) ? (
          <ResetDefaultButton onReset={() => resetKey('behaviour.cleanAfterMinutes')} />
        ) : null}
      </div>
      <p className="hint">{idleCleanupDefaultNote(language)}</p>

      <div className="field">
        <span title={t('behaviour.newWindowTargetHint')}>{t('behaviour.newWindowTarget')}</span>
        <select
          aria-label={t('behaviour.newWindowTarget')}
          onChange={(event) =>
            void write({ newWindowTarget: event.target.value === 'tab' ? 'tab' : 'little' })
          }
          value={values.newWindowTarget}
        >
          <option value="little">{t('behaviour.newWindowLittle')}</option>
          <option value="tab">{t('behaviour.newWindowTab')}</option>
        </select>
        {!isDefault('behaviour.newWindowTarget', values.newWindowTarget) ? (
          <ResetDefaultButton onReset={() => resetKey('behaviour.newWindowTarget')} />
        ) : null}
      </div>

      <label className="field">
        <span title={t('behaviour.routesHint')}>{t('behaviour.routes')}</span>
        <textarea
          aria-label={t('behaviour.routes')}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={applyRoutes}
          placeholder={copy.routesPlaceholder}
          rows={5}
          spellCheck={false}
          value={draft}
        />
      </label>
      <p className="hint">{copy.routesFormat}</p>

      {error !== null ? <p className="settings-error" role="alert">{error}</p> : null}
      {error === null ? <SavedNotice at={savedAt} text={t('behaviour.saved')} /> : null}
    </div>
  )
}

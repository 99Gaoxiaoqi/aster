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

import { useTranslate } from './use-i18n'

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
      cleanAfterMinutes: typeof state.cleanAfterMinutes === 'number' ? state.cleanAfterMinutes : 0,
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
    } catch {
      setError(t('behaviour.saveFailed'))
    }
  }

  if (values === null) return <p className="hint">{error ?? t('behaviour.reading')}</p>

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

      <label className="field">
        <span>{t('behaviour.quickLookLinks')}</span>
        <select
          aria-label={t('behaviour.quickLookLinks')}
          onChange={(event) => void write({ openLinksInQuickLook: event.target.value === 'on' })}
          value={values.openLinksInQuickLook ? 'on' : 'off'}
        >
          <option value="off">{t('behaviour.off')}</option>
          <option value="on">{t('behaviour.on')}</option>
        </select>
        <small>{t('behaviour.quickLookLinksHint')}</small>
      </label>

      <label className="field">
        <span>{t('behaviour.tidyTitles')}</span>
        <select
          aria-label={t('behaviour.tidyTitles')}
          onChange={(event) => void write({ tidyTabTitles: event.target.value === 'on' })}
          value={values.tidyTabTitles ? 'on' : 'off'}
        >
          <option value="off">{t('behaviour.off')}</option>
          <option value="on">{t('behaviour.on')}</option>
        </select>
        <small>{t('behaviour.tidyTitlesHint')}</small>
      </label>

      <label className="field">
        <span>{t('behaviour.tidyDownloads')}</span>
        <select
          aria-label={t('behaviour.tidyDownloads')}
          onChange={(event) => void write({ tidyDownloadNames: event.target.value === 'on' })}
          value={values.tidyDownloadNames ? 'on' : 'off'}
        >
          <option value="off">{t('behaviour.off')}</option>
          <option value="on">{t('behaviour.on')}</option>
        </select>
        <small>{t('behaviour.tidyDownloadsHint')}</small>
      </label>

      <label className="field">
        <span>{t('behaviour.warnQuit')}</span>
        <select
          aria-label={t('behaviour.warnQuit')}
          onChange={(event) => void write({ warnBeforeQuit: event.target.value === 'on' })}
          value={values.warnBeforeQuit ? 'on' : 'off'}
        >
          <option value="off">{t('behaviour.off')}</option>
          <option value="on">{t('behaviour.on')}</option>
        </select>
        <small>{t('behaviour.warnQuitHint')}</small>
      </label>

      <label className="field">
        <span>{t('behaviour.idleCleanup')}</span>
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
        <small>{t('behaviour.idleCleanupHint')}</small>
      </label>

      <label className="field">
        <span>{t('behaviour.newWindowTarget')}</span>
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
        <small>{t('behaviour.newWindowTargetHint')}</small>
      </label>

      <label className="field">
        <span>{t('behaviour.routes')}</span>
        <textarea
          aria-label={t('behaviour.routes')}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={applyRoutes}
          rows={5}
          spellCheck={false}
          value={draft}
        />
        <small>
          一行一条：<code>匹配规则 -&gt; external</code> 交给系统浏览器，
          <code>匹配规则 -&gt; rewrite:目标</code> 改写到别的地址；<code>#</code> 开头是注释。
          没有规则时行为完全不变。
        </small>
      </label>

      {error !== null ? <p className="chat-error" role="alert">{error}</p> : null}
      {error === null && savedAt > 0 ? <p className="hint">{t('behaviour.saved')}</p> : null}
    </div>
  )
}

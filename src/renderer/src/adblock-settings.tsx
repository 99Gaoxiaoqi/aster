import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { ShieldOff } from 'lucide-react'

import { SettingsEmptyState } from './settings-empty-state'
import { useLanguage, useTranslate } from './use-i18n'

import {
  ALLOWLIST_LIMIT,
  blockCountLabel,
  normalizeSite,
  setSiteAllowed,
} from './adblock-allowlist'

import { adblockCopy, type AdblockCopy } from './copy/adblock-copy'

/**
 * The adblock block on the settings page.
 *
 * Two rules govern this file, both from the module that owns the engine:
 *
 * 1. **Show what was read, never what we hoped.** Every channel returns the full state, and the
 *    returned value overwrites local state unconditionally. An optimistic update that disagrees with
 *    the store is how a switch ends up looking off while the setting is on.
 * 2. **Do not claim an effect the feature cannot have yet.** The count comes from the network layer,
 *    so it is a reading; a list that has never been downloaded says so instead of showing zero rules
 *    as if it were empty by choice.
 */
import type { AdblockReport as AdblockState } from '../../shared/types'

const EMPTY: AdblockState = {
  enabled: false,
  rules: [],
  allowlist: [],
  blocked: 0,
  subscriptions: { lists: [], updated: null, failures: [] }
}

type Translate = (key: string, params?: Record<string, string | number>) => string

export interface AdblockSettingsViewProps {
  state: AdblockState
  read: boolean
  draft: string
  notice: string
  refreshing: boolean
  copy: AdblockCopy
  t: Translate
  onToggle: (enabled: boolean) => void
  onToggleList: (id: string, enabled: boolean) => void
  onRefresh: () => void
  onDraftChange: (value: string) => void
  onAddSite: () => void
  onRemoveSite: (site: string) => void
}

/**
 * The refresh call owns the one transition that is not a state read: it keeps the old report on
 * screen until the new one arrives, reports list failures separately from a failed IPC call, and
 * always clears the caller's busy state in `finally`.
 */
export const runAdblockRefresh = async (
  refresh: () => Promise<AdblockState>,
  onState: (next: AdblockState | undefined) => void,
  onListFailed: () => void,
  onSaveFailed: () => void
): Promise<AdblockState | undefined> => {
  try {
    const next = await refresh()
    onState(next)
    if ((next.subscriptions?.failures ?? []).length > 0) onListFailed()
    return next
  } catch {
    onSaveFailed()
    return undefined
  }
}

export function AdblockSettingsView({
  state,
  read,
  draft,
  notice,
  refreshing,
  copy,
  t,
  onToggle,
  onToggleList,
  onRefresh,
  onDraftChange,
  onAddSite,
  onRemoveSite
}: AdblockSettingsViewProps): ReactElement {
  const failures = state.subscriptions.failures ?? []
  const failureSummary =
    failures.length > 0 ? copy.failureSummary.replace('{count}', String(failures.length)) : ''
  return (
    <section className="adblock-settings" aria-label={t('adblock.section')}>
      <h3>{t('adblock.section')}</h3>
      <label className="adblock-row">
        <input type="checkbox" checked={state.enabled} onChange={(event) => onToggle(event.target.checked)} />
        <span>{t('adblock.enable')}</span>
      </label>

      <p className="adblock-status">{blockCountLabel(state.enabled, 'wired', state.blocked, t)}</p>

      {!read ? <p className="adblock-status">{t('adblock.notRead')}</p> : null}

      <div
        className="adblock-lists"
        role="group"
        aria-labelledby="adblock-lists-title"
        aria-describedby={read && !state.enabled ? 'adblock-lists-disabled' : undefined}
        aria-busy={refreshing ? 'true' : undefined}
      >
        <p id="adblock-lists-title" className="adblock-status">{t('adblock.lists')}</p>
        {read && !state.enabled ? (
          <p id="adblock-lists-disabled" className="adblock-status adblock-disabled-hint">{copy.disabledHint}</p>
        ) : null}
        {state.subscriptions.lists.map((list) => {
          const failed = failures.includes(list.id)
          const listStatus =
            list.rules > 0
              ? `${t('adblock.listRules', { count: list.rules })}${
                  list.updated === null
                    ? ''
                    : ` · ${copy.listUpdated.replace('{date}', new Date(list.updated).toLocaleString())}`
                }`
              : t('adblock.listNever')
          return (
            <div key={list.id} className="adblock-row adblock-sub-row">
              <label className="adblock-sub-label" data-disabled={!state.enabled ? 'true' : undefined}>
                <input
                  type="checkbox"
                  checked={list.enabled}
                  disabled={!state.enabled}
                  onChange={(event) => onToggleList(list.id, event.target.checked)}
                />
                <span>{list.name}</span>
              </label>
              <span className="adblock-status adblock-list-status">{listStatus}</span>
              {failed ? (
                <span className="adblock-failure">
                  <span>{copy.rowFailed}</span>
                  <button type="button" className="ghost adblock-retry" onClick={onRefresh} disabled={refreshing}>
                    {refreshing ? copy.refreshing : copy.retry}
                  </button>
                </span>
              ) : null}
            </div>
          )
        })}
        {state.subscriptions.lists.length > 0 ? (
          <>
            <div className="adblock-refresh">
              <button type="button" className="ghost" onClick={onRefresh} disabled={refreshing}>
                {refreshing ? copy.refreshing : t('adblock.refreshLists')}
              </button>
            </div>
            <p className="adblock-status adblock-summary">
              {state.subscriptions.updated === null
                ? t('adblock.listNever')
                : t('adblock.listsUpdated', { date: new Date(state.subscriptions.updated).toLocaleString() })}
              {failureSummary === '' ? '' : ` · ${failureSummary}`}
            </p>
          </>
        ) : null}
      </div>

      <div className="adblock-row">
        <input
          className="field-control"
          value={draft}
          placeholder={t('adblock.sitePlaceholder')}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onAddSite()
          }}
        />
        <button type="button" className="ghost" onClick={onAddSite}>
          {t('adblock.addException')}
        </button>
      </div>

      {state.allowlist.length === 0 ? (
        <SettingsEmptyState
          icon={<ShieldOff size={24} strokeWidth={1.75} />}
          title={t('adblock.noExceptions')}
          body={copy.exceptionsBody}
        />
      ) : (
        <ul className="adblock-list">
          {state.allowlist.map((site) => (
            <li key={site} className="adblock-item">
              <span>{site}</span>
              <button type="button" className="ghost" onClick={() => onRemoveSite(site)}>
                {t('adblock.remove')}
              </button>
            </li>
          ))}
        </ul>
      )}

      {notice !== '' ? <p className="chat-error" role="alert">{notice}</p> : null}
    </section>
  )
}

export function AdblockSettings(): ReactElement {
  const t = useTranslate()
  const copy = adblockCopy(useLanguage())
  const [state, setState] = useState<AdblockState>(EMPTY)
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState('')
  const [read, setRead] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    let mounted = true
    void window.aster.adblock
      ?.state?.()
      .then((next) => {
        if (!mounted || next === undefined) return
        setState(next)
        setRead(true)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [])

  const apply = useCallback((next: AdblockState | undefined): void => {
    // The store's answer is the truth; a failed call leaves the previous state on screen.
    if (next !== undefined) setState(next)
  }, [])

  const toggle = (enabled: boolean): void => {
    setNotice('')
    void window.aster.adblock.setEnabled(enabled).then(apply).catch(() => setNotice(t('adblock.saveFailed')))
  }

  const addSite = (): void => {
    const site = normalizeSite(draft)
    if (site === null) {
      setNotice(t('adblock.badSite'))
      return
    }
    const result = setSiteAllowed(state.allowlist, site, true)
    if (!result.changed) {
      setNotice(result.reason === 'full' ? t('adblock.listFull', { limit: ALLOWLIST_LIMIT }) : t('adblock.alreadyListed'))
      return
    }
    void window.aster.adblock
      ?.setSiteAllowed?.(site, true)
      .then(apply)
      .catch(() => setNotice(t('adblock.saveFailed')))
    setDraft('')
    setNotice('')
  }

  const removeSite = (site: string): void => {
    void window.aster.adblock.setSiteAllowed(site, false).then(apply).catch(() => setNotice(t('adblock.saveFailed')))
  }

  const toggleList = (id: string, enabled: boolean): void => {
    setNotice('')
    void window.aster.adblock.setList(id, enabled).then(apply).catch(() => setNotice(t('adblock.saveFailed')))
  }

  const refreshLists = (): void => {
    if (refreshing) return
    setNotice('')
    setRefreshing(true)
    void runAdblockRefresh(
      () => window.aster.adblock.refreshLists(),
      apply,
      () => setNotice(t('adblock.listFailed')),
      () => setNotice(t('adblock.saveFailed'))
    ).finally(() => setRefreshing(false))
  }

  return (
    <AdblockSettingsView
      state={state}
      read={read}
      draft={draft}
      notice={notice}
      refreshing={refreshing}
      copy={copy}
      t={t}
      onToggle={toggle}
      onToggleList={toggleList}
      onRefresh={refreshLists}
      onDraftChange={setDraft}
      onAddSite={addSite}
      onRemoveSite={removeSite}
    />
  )
}

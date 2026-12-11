import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import type { OrganizeApplied, OrganizeResult } from '../../shared/tab-organize'
import { useShell } from './store'
import { useTranslate } from './use-i18n'

/**
 * "Organise my tabs" - a proposal, then a decision.
 *
 * The three screens this component can be in are the whole feature, and they are separate states rather
 * than flags so that "shown" and "applied" cannot both be true:
 *
 *   asking   a model turn is in flight; nothing is drawn that implies a grouping
 *   ready    a proposal, listed, with Apply and Cancel. Cancel is a plain close: it sends nothing, so
 *            there is no path by which viewing a proposal can move a tab
 *   applied  what changed, with Undo. The undo lives in main (`OrganizeSessions`), keyed on the proposal
 *            that was applied, so this button cannot undo somebody else's arrangement
 *
 * Covering the page is not optional: the page is a native view above the DOM, so an overlay that does not
 * raise `coveringPage` is painted underneath it. That counter exists for exactly this - overlays whose open
 * state lives in a component rather than the store.
 */
export function OrganizeTabs({ onClose }: { onClose: () => void }): ReactElement {
  const t = useTranslate()
  const [answer, setAnswer] = useState<OrganizeResult | null>(null)
  const [applied, setApplied] = useState<OrganizeApplied | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const { coverPage } = useShell.getState()
    coverPage(true)
    return () => coverPage(false)
  }, [])

  useEffect(() => {
    let mounted = true
    void window.aster.organize
      .suggest()
      .then((result) => {
        if (mounted) setAnswer(result)
      })
      .catch(() => {
        if (mounted) setAnswer({ ok: false, reason: 'no-tabs' })
      })
    return () => {
      mounted = false
    }
  }, [])

  const reasonText = (reason: string): string => {
    if (reason === 'no-tabs') return t('organize.why.noTabs')
    if (reason === 'too-few-tabs') return t('organize.why.tooFewTabs')
    if (reason === 'too-few-groups') return t('organize.why.tooFewGroups')
    if (reason === 'stale-proposal') return t('organize.why.stale')
    if (reason === 'no-proposal') return t('organize.why.noProposal')
    return t('organize.why.failed')
  }

  const apply = (): void => {
    setBusy(true)
    void window.aster.organize
      .apply()
      .then((result) => setApplied(result))
      .finally(() => setBusy(false))
  }

  const undo = (): void => {
    setBusy(true)
    void window.aster.organize.undo().finally(() => {
      setBusy(false)
      onClose()
    })
  }

  const header = <h2>{applied === null ? t('organize.title') : t('organize.appliedTitle')}</h2>

  if (applied !== null) {
    return (
      <div className="overlay">
        <section aria-modal="true" className="dialog" role="dialog">
          {header}
          {applied.ok ? (
            <ul className="extension-permission-list">
              {applied.applied.groups.map((group) => (
                <li key={group.id}>{`${group.name} · ${group.tabs}`}</li>
              ))}
            </ul>
          ) : (
            <p role="alert">{reasonText(applied.reason)}</p>
          )}
          <div className="dialog-actions">
            <button className="ghost" onClick={onClose} type="button">
              {t('organize.close')}
            </button>
            {applied.ok ? (
              <button className="primary" disabled={busy} onClick={undo} type="button">
                {t('organize.undo')}
              </button>
            ) : null}
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="overlay">
      <section aria-modal="true" className="dialog" role="dialog">
        {header}
        {answer === null ? <p>{t('organize.reading')}</p> : null}
        {answer !== null && !answer.ok ? <p role="alert">{reasonText(answer.reason)}</p> : null}
        {answer !== null && answer.ok ? (
          <>
            <ul className="extension-permission-list">
              {answer.proposal.groups.map((group) => (
                <li key={`${group.purpose}-${group.name}`}>{`${group.name} · ${group.tabIds.length}`}</li>
              ))}
            </ul>
            {answer.named ? null : <p>{t('organize.plainNames')}</p>}
            {answer.proposal.skipped.privateTabs + answer.proposal.skipped.pinnedTabs === 0 ? null : (
              <p>
                {t('organize.skipped', {
                  count: answer.proposal.skipped.privateTabs + answer.proposal.skipped.pinnedTabs
                })}
              </p>
            )}
          </>
        ) : null}
        <div className="dialog-actions">
          {/* Cancel sends nothing at all. That is the point, not an optimisation. */}
          <button className="ghost" onClick={onClose} type="button">
            {t('organize.cancel')}
          </button>
          {answer !== null && answer.ok ? (
            <button className="primary" disabled={busy} onClick={apply} type="button">
              {t('organize.apply')}
            </button>
          ) : null}
        </div>
      </section>
    </div>
  )
}

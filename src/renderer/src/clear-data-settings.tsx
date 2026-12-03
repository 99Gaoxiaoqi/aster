import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { CLEAR_KINDS, type ClearCounts, type ClearKind } from '../../shared/clear-data'
import { useTranslate } from './use-i18n'

/**
 * Which catalog key names each kind.
 *
 * Literal strings in a table, not `t('clear.' + kind + '.title')`: a computed key is invisible to the catalog
 * gate, so a typo would ship as a `⟦missing:…⟧` marker that no test looked for. Three of these in a row is the
 * same argument the theme picker already made.
 */
const TITLE_KEY: Record<ClearKind, string> = {
  history: 'clear.history.title',
  activity: 'clear.activity.title',
  cookies: 'clear.cookies.title',
  cache: 'clear.cache.title'
}

const COST_KEY: Record<ClearKind, string> = {
  history: 'clear.history.cost',
  activity: 'clear.activity.cost',
  cookies: 'clear.cookies.cost',
  cache: 'clear.cache.cost'
}

/**
 * The clearing block on the settings page.
 *
 * Two rules, both about not surprising the person:
 *
 *   Counts are read when the block appears and again after a clear, and they are never estimated. A
 *   row reading "0 条" has to mean there was nothing there, because the alternative reading - "we
 *   cleared it and are showing you the result" - is indistinguishable from a feature that does nothing.
 *
 *   The button takes two presses, and the second one names what it is about to destroy. A single press
 *   that clears cookies signs the person out of everything, and that is not a mistake anyone can undo
 *   by pressing the same button again.
 */
export function ClearDataSettings(): ReactElement {
  const t = useTranslate()
  const [counts, setCounts] = useState<ClearCounts | null>(null)
  const [selected, setSelected] = useState<ClearKind[]>([])
  const [confirming, setConfirming] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setCounts((await window.aster.data.counts()) as ClearCounts)
      setError(null)
    } catch {
      setError(t('clear.readFailed'))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // The confirmation lapses after three seconds: a button that stays armed is a button that fires on
  // the second thought of somebody who forgot they had pressed it. Three seconds is enough to read the
  // names it shows and commit, and short enough that coming back later finds a plain button.
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), 3000)
    return () => clearTimeout(timer)
  }, [confirming])

  const toggle = (kind: ClearKind) => {
    setConfirming(false)
    setMessage(null)
    setSelected((current) => (current.includes(kind) ? current.filter((entry) => entry !== kind) : [...current, kind]))
  }

  const run = async () => {
    if (!confirming) {
      setConfirming(true)
      return
    }
    setConfirming(false)
    try {
      const result = await window.aster.data.clear(selected)
      const names = result.cleared.map((kind) => t(TITLE_KEY[kind as ClearKind])).join(', ')
      setMessage(names === '' ? t('clear.nothingCleared') : t('clear.cleared', { names }))
      setError(result.unknown.length > 0 ? t('clear.unknownKinds', { names: result.unknown.join(', ') }) : null)
      setSelected([])
      await refresh()
    } catch {
      setError(t('clear.failed'))
    }
  }

  return (
    <div>
      <h3>{t('clear.title')}</h3>
      <p className="hint">{t('clear.intro')}</p>

      <ul className="clear-list">
        {CLEAR_KINDS.map((kind) => (
          <li key={kind}>
            <label className="field">
              <span>
                <input
                  checked={selected.includes(kind)}
                  onChange={() => toggle(kind)}
                  type="checkbox"
                />{' '}
                {t(TITLE_KEY[kind])}
                {counts === null
                  ? ''
                  : t('clear.rowCount', {
                      count: counts[kind] ?? 0,
                      unit: kind === 'cache' ? t('clear.unit.megabytes') : t('clear.unit.items')
                    })}
              </span>
              <small>{t(COST_KEY[kind])}</small>
            </label>
          </li>
        ))}
      </ul>

      <button
        className={confirming ? 'danger' : undefined}
        data-disabled-reason={selected.length === 0 ? t('clear.nothingSelected') : undefined}
        disabled={selected.length === 0}
        onClick={() => void run()}
        type="button"
      >
        {confirming
          ? t('clear.confirmNamed', { names: selected.map((kind) => t(TITLE_KEY[kind])).join(', ') })
          : t('clear.confirmButton')}
      </button>

      {error !== null ? (
        <p className="chat-error" role="alert">
          {error}
        </p>
      ) : null}
      {message !== null ? <p className="hint">{message}</p> : null}
      {counts === null && error === null ? <p className="hint">{t('clear.reading')}</p> : null}
    </div>
  )
}

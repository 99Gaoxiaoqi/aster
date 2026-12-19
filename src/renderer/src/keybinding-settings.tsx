import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import type { Bilingual } from '../../shared/actions'
import { useLanguage, useTranslate } from './use-i18n'
import { keybindingRowLabel } from './keybinding-labels'
import { keybindingDisplay } from './keybinding-display'
import { keyCaptureAriaLabel } from './copy/settings-a11y'
import { SavedNotice } from './setting-controls'
import { useKeyResetRegistration, useSettingsReset } from './settings-reset'

/**
 * Rebinding, on the settings page.
 *
 * The capture is the whole feature, and it is easy to get wrong in a way that loses data: while it is
 * armed, the app's own shortcuts have to be ignored, or pressing Ctrl+W to rebind something closes the
 * tab you were reading. So the capture listens on its own input, calls `preventDefault` and
 * `stopPropagation`, and reads the modifiers off the event rather than letting the key travel.
 *
 * What is saved is only what changed: a row that was never touched keeps `null` here (no override) and
 * the table's own key wins. Clearing a row saves `null` as an override - deliberately unbound - because
 * "put it back on next launch" is not what anybody means by clearing it.
 */
interface Row {
  id: string
  label: Bilingual
  accelerator: string | null
  override: string | null
}

interface KeybindingState {
  table: Row[]
  collisions: Array<{ accelerator: string; ids: string[] }>
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta'])

/** `{key: 'T', ctrlKey: true, shiftKey: true}` -> `CmdOrCtrl+Shift+T`. */
export const acceleratorFromEvent = (event: {
  key: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}): string | null => {
  if (MODIFIER_KEYS.has(event.key)) return null
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key
  const named: Record<string, string> = {
    Escape: 'Escape',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ' ': 'Space',
    '+': 'Plus'
  }
  const name = named[event.key] ?? key
  const parts: string[] = []
  // CmdOrCtrl, not Ctrl: the same file has to make sense on a Mac, and the matcher already reads it.
  if (event.ctrlKey || event.metaKey) parts.push('CmdOrCtrl')
  if (event.shiftKey) parts.push('Shift')
  if (event.altKey) parts.push('Alt')
  // A bare letter is not a shortcut: it would fire while typing in the address bar.
  if (parts.length === 0) return null
  return [...parts, name].join('+')
}

export function KeybindingSettings(): ReactElement {
  const language = useLanguage()
  const t = useTranslate()
  const [state, setState] = useState<KeybindingState | null>(null)
  const [armed, setArmed] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState(0)
  const { announce } = useSettingsReset()

  const adopt = useCallback((next: unknown) => {
    if (next === null || typeof next !== 'object') return
    const typed = next as KeybindingState
    setState({
      table: Array.isArray(typed.table) ? typed.table : [],
      collisions: Array.isArray(typed.collisions) ? typed.collisions : []
    })
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.aster.keybindings
      .get()
      .then((next) => {
        if (!cancelled) adopt(next)
      })
      .catch(() => {
        if (!cancelled) setError(t('keys.readFailed'))
      })
    return () => {
      cancelled = true
    }
  }, [adopt])

  const save = useCallback(async (rows: Row[]): Promise<boolean> => {
    // Only rows whose current key differs from the table's own are written; everything else is "no
    // opinion", which is what keeps a later change to the table's defaults visible to this user.
    const overrides: Record<string, string | null> = {}
    for (const row of rows) {
      if (row.override !== null) overrides[row.id] = row.override
      else if (row.accelerator === null) overrides[row.id] = null
    }
    try {
      const result = await window.aster.keybindings.save(overrides)
      if (!result.saved) {
        setError(result.reason ?? t('keys.saveFailed'))
        return false
      }
      setError(null)
      setSavedAt(Date.now())
      adopt(await window.aster.keybindings.get())
      return true
    } catch {
      setError(t('keys.saveFailed'))
      return false
    }
  }, [adopt, t])

  const resetAll = useCallback(async (): Promise<void> => {
    if (state === null) return
    const saved = await save(state.table.map((entry) => ({ ...entry, override: null })))
    if (saved) announce('keys.resetAllDone')
  }, [announce, save, state, t])
  const hasOverrides = state !== null && state.table.some((row) => row.override !== null)
  useKeyResetRegistration(hasOverrides, resetAll)

  if (state === null) return <p className="settings-status">{error ?? t('keys.reading')}</p>

  const labelOf = (id: string): string => {
    const other = state.table.find((entry) => entry.id === id)
    return other === undefined ? id : keybindingRowLabel(other, language)
  }

  return (
    <div>
      <h3 title={t('keys.hint')}>{t('keys.title')}</h3>
      <p className="hint key-collision-hint">{t('keys.collisionHint')}</p>

      <ul className="key-list">
        {state.table.map((row) => {
          const clash = state.collisions.find((collision) => collision.ids.includes(row.id))
          const clashKey =
            clash === undefined
              ? null
              : (keybindingDisplay({ accelerator: clash.accelerator, override: null }) ?? clash.accelerator)
          const others =
            clash === undefined
              ? ''
              : clash.ids
                  .filter((id) => id !== row.id)
                  .map((id) => labelOf(id))
                  .join(language === 'en' ? ', ' : '、')
          const collisionId = `key-collision-${row.id}`
          return (
          <li data-conflict={clash !== undefined ? 'true' : undefined} key={row.id}>
            <span className="key-label">{keybindingRowLabel(row, language)}</span>
            <button
              aria-describedby={clash !== undefined ? collisionId : undefined}
              aria-label={keyCaptureAriaLabel(
                language,
                keybindingRowLabel(row, language),
                keybindingDisplay(row) ?? t('keys.none')
              )}
              className="ghost key-capture"
              data-armed={armed === row.id ? 'true' : undefined}
              onBlur={() => setArmed(null)}
              onKeyDown={(event) => {
                if (armed !== row.id) return
                event.preventDefault()
                event.stopPropagation()
                if (event.key === 'Escape') {
                  setArmed(null)
                  return
                }
                if (event.key === 'Backspace') {
                  setArmed(null)
                  void save(state.table.map((entry) => (entry.id === row.id ? { ...entry, override: null, accelerator: null } : entry)))
                  return
                }
                const next = acceleratorFromEvent(event)
                if (next === null) return
                setArmed(null)
                void save(state.table.map((entry) => (entry.id === row.id ? { ...entry, override: next } : entry)))
              }}
              onClick={() => setArmed(row.id)}
              type="button"
            >
              {armed === row.id ? t('keys.armed') : (keybindingDisplay(row) ?? t('keys.none'))}
            </button>
            {row.override !== null && row.override !== row.accelerator ? (
              <button
                className="ghost key-reset"
                onClick={() => void save(state.table.map((entry) => (entry.id === row.id ? { ...entry, override: null } : entry)))}
                type="button"
              >
                {t('keys.reset')}
              </button>
            ) : null}
            {clash !== undefined && clashKey !== null ? (
              <p className="key-collision" id={collisionId} role="note">
                {t('keys.collisionRow', { key: clashKey, other: others })}
              </p>
            ) : null}
          </li>
          )
        })}
      </ul>

      {error !== null ? (
        <p className="settings-error" role="alert">
          {error}
        </p>
      ) : null}
      <SavedNotice at={savedAt} text={t('keys.saved')} />
    </div>
  )
}

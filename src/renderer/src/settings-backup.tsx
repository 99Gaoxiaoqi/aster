/**
 * Settings › General › Backup & Restore (#264).
 *
 * The main process owns every write: this card asks for an export (native save dialog + file write),
 * asks for a preview (native open dialog + per-key validation), shows what would change, and asks to
 * apply or undo. `apply` sends no settings, only the word: the plan it commits is the one main built.
 *
 * Undo is single-level and lapses after ten seconds. The toast carries the same action as the inline
 * row; whichever is pressed first wins and the other answers "nothing to undo" without touching data.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { SETTINGS_BACKUP_LABELS, SETTINGS_BACKUP_UNDO_MS } from '../../shared/settings-backup'
import type { SettingsBackupPreview } from '../../shared/settings-backup'
import { settingsBackupCopy } from './copy/settings-backup'
import { useLanguage } from './use-i18n'
import { useShell } from './store'

const displayValue = (value: unknown, empty: string, on: string, off: string): string => {
  if (typeof value === 'string') return value === '' ? empty : value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? on : off
  if (value === null || value === undefined) return '—'
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function SettingsBackup(): ReactElement {
  const language = useLanguage()
  const copy = settingsBackupCopy(language)
  const showToast = useShell((state) => state.showToast)

  const [busy, setBusy] = useState<'export' | 'import' | null>(null)
  const [preview, setPreview] = useState<SettingsBackupPreview | null>(null)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; canUndo: boolean } | null>(null)
  const [undoing, setUndoing] = useState(false)

  const dialogRef = useRef<HTMLElement | null>(null)
  const importRef = useRef<HTMLButtonElement | null>(null)
  const previewOpenRef = useRef(false)
  const mountedRef = useRef(true)
  const undoingRef = useRef(false)
  const undoTimerRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (preview !== null) {
      previewOpenRef.current = true
      dialogRef.current?.focus()
      return
    }
    if (previewOpenRef.current) {
      previewOpenRef.current = false
      importRef.current?.focus()
    }
  }, [preview])

  // The settings dialog's own Tab trap walks every control in the page, so while this nested modal
  // is open a Tab can step behind its scrim. Pull focus back to the dialog's own buttons.
  useEffect(() => {
    if (preview === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      if (dialog === null) return
      const controls = Array.from(
        dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0)
      if (controls.length === 0) return
      if (controls.includes(document.activeElement as HTMLElement)) return
      event.preventDefault()
      ;(event.shiftKey ? controls[controls.length - 1] : controls[0])?.focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [preview])

  const stopUndoTimer = (): void => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
  }

  const undoNow = useCallback(async (): Promise<void> => {
    if (undoingRef.current) return
    undoingRef.current = true
    setUndoing(true)
    try {
      const result = await window.aster.settingsBackup.undo()
      if (!mountedRef.current) return
      stopUndoTimer()
      if (result.status === 'undone') {
        setNote({ text: copy.undoneNote, canUndo: false })
        setError(null)
        showToast(copy.undoToast)
      } else {
        setNote({ text: copy.undoUnavailable, canUndo: false })
        setError(result.error === 'no-store' ? (copy.error['no-store'] ?? null) : null)
        showToast(copy.undoUnavailable)
      }
    } catch {
      if (mountedRef.current) setError(copy.error['undo-failed'] ?? null)
    } finally {
      undoingRef.current = false
      if (mountedRef.current) setUndoing(false)
    }
  }, [copy, showToast])

  const exportNow = async (): Promise<void> => {
    setBusy('export')
    setError(null)
    try {
      const result = await window.aster.settingsBackup.export()
      if (!mountedRef.current) return
      if (result.status === 'exported') {
        showToast(copy.exportedToast(result.count))
      } else if (result.status === 'error') {
        setError(copy.error[result.error] ?? copy.error['write-failed'] ?? null)
      }
    } catch {
      if (mountedRef.current) setError(copy.error['write-failed'] ?? null)
    } finally {
      if (mountedRef.current) setBusy(null)
    }
  }

  const previewNow = async (): Promise<void> => {
    setBusy('import')
    setError(null)
    setNote(null)
    try {
      const result = await window.aster.settingsBackup.preview()
      if (!mountedRef.current) return
      if (result.status === 'ready') setPreview(result.preview)
      else if (result.status === 'error') setError(copy.error[result.error] ?? copy.error['read-failed'] ?? null)
    } catch {
      if (mountedRef.current) setError(copy.error['read-failed'] ?? null)
    } finally {
      if (mountedRef.current) setBusy(null)
    }
  }

  const applyNow = async (): Promise<void> => {
    if (applying) return
    setApplying(true)
    setError(null)
    try {
      const result = await window.aster.settingsBackup.apply()
      if (!mountedRef.current) return
      if (result.status === 'applied') {
        setPreview(null)
        if (result.applied === 0) {
          setNote({ text: copy.noChanges, canUndo: false })
          return
        }
        const applied = result.applied
        setNote({ text: copy.appliedToast(applied), canUndo: true })
        stopUndoTimer()
        undoTimerRef.current = window.setTimeout(() => {
          undoTimerRef.current = null
          if (mountedRef.current) setNote((current) => (current === null ? null : { ...current, canUndo: false }))
        }, SETTINGS_BACKUP_UNDO_MS)
        showToast(copy.appliedToast(applied), { label: copy.undo, run: () => void undoNow() })
      } else {
        setError(copy.error[result.error] ?? copy.error['no-store'] ?? null)
      }
    } catch {
      if (mountedRef.current) setError(copy.error['no-store'] ?? null)
    } finally {
      if (mountedRef.current) setApplying(false)
    }
  }

  const closePreview = (): void => {
    if (applying) return
    setPreview(null)
  }

  const labelFor = (key: string, fallback: string): string => {
    const labels = SETTINGS_BACKUP_LABELS[key]
    if (labels === undefined) return fallback
    return language === 'en' ? labels.en : labels.zh
  }

  const format = (value: unknown): string => displayValue(value, copy.valueEmpty, copy.valueOn, copy.valueOff)

  return (
    <section className="settings-section settings-backup">
      <h3>{copy.section}</h3>
      <p className="settings-status">{copy.hint}</p>
      <div className="settings-backup-actions">
        <button className="primary" disabled={busy !== null} onClick={() => void exportNow()} type="button">
          {busy === 'export' ? copy.exporting : copy.exportButton}
        </button>
        <button className="ghost" disabled={busy !== null} onClick={() => void previewNow()} ref={importRef} type="button">
          {busy === 'import' ? copy.reading : copy.importButton}
        </button>
      </div>
      {error !== null ? (
        <p className="chat-error" role="alert">
          {error}
        </p>
      ) : null}
      {note !== null ? (
        <div className="settings-backup-note" role="status">
          <span>{note.text}</span>
          {note.canUndo ? (
            <button className="ghost" disabled={undoing} onClick={() => void undoNow()} type="button">
              {copy.undo}
            </button>
          ) : null}
        </div>
      ) : null}

      {preview !== null ? (
        <div
          className="overlay"
          onMouseDown={(event) => {
            if (event.target !== event.currentTarget) return
            // The press must not run its default focus change: closePreview() hands focus back to the
            // import button, and the browser would move it to <body> right after. preventDefault stops
            // that without cancelling the click, so the scrim still dismisses on the same press.
            event.preventDefault()
            closePreview()
          }}
          role="presentation"
        >
          <section
            aria-label={copy.ariaPreview}
            aria-modal="true"
            className="dialog settings-backup-dialog"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closePreview()
              }
            }}
            ref={dialogRef}
            role="dialog"
            tabIndex={-1}
          >
            <h2>{copy.importTitle}</h2>
            {preview.changes.length > 0 ? (
              <>
                <p>{copy.importIntro(preview.changes.length)}</p>
                <ul aria-label={copy.ariaChanges} className="settings-backup-changes">
                  {preview.changes.map((change) => (
                    <li key={change.key}>
                      <span className="settings-backup-label">{labelFor(change.key, change.label)}</span>
                      <span className="settings-backup-values">
                        <span className="settings-backup-from">{format(change.from)}</span>
                        <span aria-hidden="true"> → </span>
                        <span className="settings-backup-to">{format(change.to)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{copy.noChanges}</p>
            )}
            {preview.unchanged > 0 ? (
              <p className="settings-backup-unchanged">{copy.unchanged(preview.unchanged)}</p>
            ) : null}
            {preview.skipped.length > 0 ? (
              <>
                <p>{copy.skippedTitle(preview.skipped.length)}</p>
                <ul aria-label={copy.ariaSkipped} className="settings-backup-skipped">
                  {preview.skipped.map((entry) => (
                    <li key={`${entry.key}:${entry.reason}`}>
                      <code>{entry.key}</code>
                      <span>{copy.skipReason[entry.reason]}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <div className="dialog-actions">
              <button className="ghost" disabled={applying} onClick={closePreview} type="button">
                {preview.changes.length > 0 ? copy.cancel : copy.close}
              </button>
              {preview.changes.length > 0 ? (
                <button className="primary" disabled={applying} onClick={() => void applyNow()} type="button">
                  {applying ? copy.applying : copy.apply(preview.changes.length)}
                </button>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}
    </section>
  )
}

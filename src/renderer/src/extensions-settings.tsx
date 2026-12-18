import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Puzzle } from 'lucide-react'

import type { ExtensionInstallCode, ExtensionResult, ExtensionState } from '../../shared/extensions'
import { settingsB7Copy } from './copy/settings-b7'
import { SettingsEmptyState } from './settings-empty-state'
import { useLanguage, useTranslate } from './use-i18n'

type Translate = (key: string, params?: Record<string, string | number>) => string

/** Codes that mean nothing was installed, or what was installed does not run. */
const FAILURE_CODES: Record<ExtensionInstallCode, boolean> = {
  added: false,
  updated: false,
  cancelled: false,
  already: false,
  'missing-folder': true,
  'missing-files': true,
  'no-manifest': true,
  'bad-manifest': true,
  'no-version': true,
  'manifest-v2': true,
  'bad-package': true,
  'bad-signature': true,
  failed: true
}

/** The last install's outcome, in words. Each code has its own sentence so no failure reads as silence. */
const resultLine = (result: ExtensionResult, t: Translate): string => {
  const name = result.name ?? ''
  switch (result.code) {
    case 'added':
      return t('extension.result.added', { name })
    case 'updated':
      return t('extension.result.updated', { name })
    case 'cancelled':
      return t('extension.result.cancelled')
    case 'already':
      return t('extension.result.already', { name })
    case 'missing-folder':
      return t('extension.result.missingFolder', { name })
    case 'missing-files':
      return t('extension.result.missingFiles', { name })
    case 'no-manifest':
      return t('extension.result.noManifest')
    case 'bad-manifest':
      return t('extension.result.badManifest')
    case 'no-version':
      return t('extension.result.noVersion')
    case 'manifest-v2':
      return t('extension.result.manifestV2')
    case 'bad-package':
      return t('extension.result.badPackage')
    case 'bad-signature':
      return t('extension.result.badSignature')
    case 'failed':
      return t('extension.result.failed', { detail: result.detail ?? '' })
  }
}

/**
 * Settings › Extensions: what is installed, on or off, pinned, and the two ways to add one.
 *
 * The list is read from main and replaced by every answer, never merged with a local guess. An
 * optimistic toggle that the store then refused is exactly the failure this surface exists to avoid:
 * a switch that is off on screen while the extension runs.
 *
 * "Off" is not a state Chromium has. This page says what happens - the extension is unloaded - rather
 * than showing a disabled switch that implies a paused extension still in memory.
 */
export function ExtensionsSettings(): ReactElement {
  const t = useTranslate()
  const copy = settingsB7Copy(useLanguage())
  const [state, setState] = useState<ExtensionState | null>(null)
  const [notice, setNotice] = useState('')
  const [resultError, setResultError] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  /** The extension whose Remove button has been pressed once. Removing deletes its data, so it asks. */
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void window.aster.extensions
      ?.state?.()
      .then((next) => {
        if (live) setState(next)
      })
      .catch(() => {
        if (live) setNotice(t('extension.readFailed'))
      })
    const off = window.aster.onEvent((event) => {
      if (event.type === 'extensions') setState(event.state)
      else if (event.type === 'extensionResult') {
        setNotice(resultLine(event.result, t))
        setResultError(FAILURE_CODES[event.result.code] === true)
      }
    })
    return () => {
      live = false
      off()
    }
  }, [t])

  /** Every mutation answers with the state it produced; the answer replaces what is on screen. */
  const run = (work: () => Promise<ExtensionState>, id: string): void => {
    setBusy(id)
    setNotice('')
    setResultError(false)
    setConfirmRemoveId(null)
    void work()
      .then((next) => setState(next))
      .catch(() => {
        setNotice(t('extension.actionFailed'))
        setResultError(true)
      })
      .finally(() => setBusy(null))
  }

  const list = state?.list ?? []
  const available = state?.available ?? false
  /** Why the two add buttons are unavailable, in words, rather than a greyed control with no reason. */
  const addUnavailableReason =
    state === null || available
      ? undefined
      : t('extension.unavailable', { reason: state.error ?? t('extension.unavailableNoReason') })

  return (
    <section aria-label={t('extension.section')} className="extensions-settings">
      <h3>{t('extension.section')}</h3>
      <div className="extensions-toolbar">
        {available && list.length === 0 ? null : (
          <button
            className="ghost"
            data-disabled-reason={addUnavailableReason}
            disabled={!available || busy !== null}
            onClick={() => run(() => window.aster.extensions.loadUnpacked(), 'load')}
            type="button"
          >
            {t('extension.loadUnpacked')}
          </button>
        )}
        <button
          className="ghost"
          data-disabled-reason={addUnavailableReason}
          disabled={!available || busy !== null}
          onClick={() => run(() => window.aster.extensions.installFile(), 'file')}
          type="button"
        >
          {t('extension.installFile')}
        </button>
      </div>

      {state !== null && !available ? (
        <p className="extensions-status" role="alert">
          {t('extension.unavailable', { reason: state.error ?? t('extension.unavailableNoReason') })}
        </p>
      ) : null}

      {state?.installing == null ? null : (
        <p className="extensions-status" role="status">
          {t('extension.installing', { name: state.installing.name })}
        </p>
      )}

      {available && list.length === 0 ? (
        <SettingsEmptyState
          icon={<Puzzle size={24} strokeWidth={1.75} />}
          title={copy.extensionsTitle}
          body={t('extension.empty')}
          action={{
            label: t('extension.loadUnpacked'),
            onClick: () => run(() => window.aster.extensions.loadUnpacked(), 'load'),
            disabled: !available || busy !== null
          }}
        />
      ) : null}

      <ul className="extensions-list">
        {list.map((extension) => (
          <li className="extensions-item" key={extension.id}>
            <div className="extensions-about">
              <span className="extensions-name">{extension.name}</span>
              <span className="extensions-meta">
                {extension.version}
                {extension.enabled ? '' : ` · ${t('extension.off')}`}
                {extension.missingFiles === true ? ` · ${t('extension.missing')}` : ''}
                {extension.unpacked === undefined ? '' : ` · ${t('extension.unpacked')}`}
              </span>
            </div>
            <div className="extensions-actions">
              <label className="extensions-toggle">
                <input
                  aria-label={t('extension.toggle', { name: extension.name })}
                  checked={extension.enabled}
                  disabled={busy !== null}
                  onChange={(event) =>
                    run(
                      () => window.aster.extensions.setEnabled(extension.id, event.target.checked),
                      extension.id
                    )
                  }
                  type="checkbox"
                />
                <span>{extension.enabled ? t('extension.on') : t('extension.disabled')}</span>
              </label>
              <button
                className="ghost"
                disabled={busy !== null}
                onClick={() =>
                  run(() => window.aster.extensions.setPinned(extension.id, !extension.pinned), extension.id)
                }
                type="button"
              >
                {extension.pinned ? t('extension.unpin') : t('extension.pin')}
              </button>
              {extension.hasOptions ? (
                <button
                  className="ghost"
                  onClick={() => void window.aster.extensions.openOptions(extension.id)}
                  type="button"
                >
                  {t('extension.options')}
                </button>
              ) : null}
              {extension.unpacked === undefined ? null : (
                <button
                  className="ghost"
                  disabled={busy !== null}
                  onClick={() => run(() => window.aster.extensions.reload(extension.id), extension.id)}
                  type="button"
                >
                  {t('extension.reload')}
                </button>
              )}
              {confirmRemoveId === extension.id ? (
                <>
                  {/* Removing an extension deletes the data it stored; the second press is the one
                      that does it, and the first only names what is about to go. */}
                  <button
                    className="ghost"
                    disabled={busy !== null}
                    onClick={() => run(() => window.aster.extensions.remove(extension.id), extension.id)}
                    type="button"
                  >
                    {t('extension.removeConfirm', { name: extension.name })}
                  </button>
                  <button
                    className="ghost"
                    disabled={busy !== null}
                    onClick={() => setConfirmRemoveId(null)}
                    type="button"
                  >
                    {t('extension.cancel')}
                  </button>
                </>
              ) : (
                <button
                  className="ghost"
                  disabled={busy !== null}
                  onClick={() => setConfirmRemoveId(extension.id)}
                  type="button"
                >
                  {t('extension.remove')}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {notice === '' ? null : resultError ? (
        <p className="chat-error" role="alert">
          {notice}
        </p>
      ) : (
        <p className="extensions-status" role="status">
          {notice}
        </p>
      )}
    </section>
  )
}

import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useTranslate } from './use-i18n'

interface ProfileRow {
  id: string
  name: string
  createdAt: number
  spaceCount: number
}

/**
 * Settings › Profiles.
 *
 * A profile is the unit sign-ins live in, so this list is the only place they can be named or taken away.
 * Deleting one is deliberately two presses, and the second press says what it costs: every cookie, every
 * history row and every bookmark that profile kept is about to be gone from this computer, and the spaces
 * that browsed there will open in Default instead. Undo does not exist for that.
 *
 * The count beside each name comes from the spaces store, not from a cached copy: it has to agree with the
 * picker in the space bar, which reads the same store.
 */
export function ProfilesSettings(): ReactElement {
  const t = useTranslate()
  const [rows, setRows] = useState<ProfileRow[]>([])
  const [defaultId, setDefaultId] = useState('default')
  const [read, setRead] = useState(false)
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const state = await window.aster.profiles.state()
      setRows(state.profiles)
      setDefaultId(state.defaultProfileId)
      setRead(true)
    } catch {
      setNotice(t('profiles.readFailed'))
      setRead(true)
    }
  }, [t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const create = async (): Promise<void> => {
    if (busy) return
    const name = newName.trim()
    setBusy(true)
    try {
      const made = await window.aster.profiles.create(name === '' ? t('profiles.defaultName', { number: rows.length + 1 }) : name)
      if (made === null) {
        setNotice(t('profiles.createFailed'))
        return
      }
      setNewName('')
      setNotice('')
      await refresh()
    } catch {
      setNotice(t('profiles.createFailed'))
    } finally {
      setBusy(false)
    }
  }

  const rename = async (id: string, value: string): Promise<void> => {
    const name = value.trim()
    setEditing(null)
    if (name === '' || busy) return
    setBusy(true)
    try {
      const saved = await window.aster.profiles.rename(id, name)
      if (saved === null) {
        setNotice(t('profiles.renameFailed'))
        return
      }
      setNotice('')
      await refresh()
    } catch {
      setNotice(t('profiles.renameFailed'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string): Promise<void> => {
    if (busy) return
    setConfirming(null)
    setBusy(true)
    try {
      const result = await window.aster.profiles.remove(id)
      if (!result.ok) {
        setNotice(t('profiles.deleteFailed'))
        return
      }
      setNotice('')
      await refresh()
    } catch {
      setNotice(t('profiles.deleteFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="profiles-settings" aria-label={t('profiles.section')}>
      <div className="profiles-title">{t('profiles.section')}</div>
      <p className="profiles-hint">{t('profiles.hint')}</p>

      {!read ? <p className="profiles-status">{t('profiles.reading')}</p> : null}

      <ul className="profiles-list">
        {rows.map((profile) => (
          <li key={profile.id} className="profiles-row">
            {editing?.id === profile.id ? (
              <form
                className="profiles-edit"
                onSubmit={(event) => {
                  event.preventDefault()
                  void rename(profile.id, editing.value)
                }}
              >
                <input
                  className="profiles-input"
                  aria-label={t('profiles.renameNamed', { name: profile.name })}
                  autoFocus
                  value={editing.value}
                  onChange={(event) => setEditing({ id: profile.id, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      // Cancel the rename, not the whole settings dialog. Without this the one key
                      // closes the page the editor lives on, and the edit is lost with it.
                      event.stopPropagation()
                      setEditing(null)
                    }
                  }}
                />
                <button type="submit" className="profiles-button" disabled={busy}>
                  {t('profiles.save')}
                </button>
              </form>
            ) : (
              <>
                <span className="profiles-name">{profile.name}</span>
                {profile.id === defaultId ? (
                  <span className="profiles-default">{t('profiles.default')}</span>
                ) : null}
                <span className="profiles-count">{t('profiles.spaceCount', { count: profile.spaceCount })}</span>
                <button
                  type="button"
                  className="profiles-button"
                  aria-label={t('profiles.renameNamed', { name: profile.name })}
                  disabled={busy}
                  onClick={() => setEditing({ id: profile.id, value: profile.name })}
                >
                  {t('profiles.rename')}
                </button>
                {profile.id === defaultId ? null : confirming === profile.id ? (
                  <>
                    <button
                      type="button"
                      className="profiles-danger"
                      aria-label={t('profiles.deleteNamed', { name: profile.name })}
                      disabled={busy}
                      onClick={() => void remove(profile.id)}
                    >
                      {t('profiles.deleteConfirm', { count: profile.spaceCount })}
                    </button>
                    <button type="button" className="profiles-button" disabled={busy} onClick={() => setConfirming(null)}>
                      {t('profiles.cancel')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="profiles-danger"
                    aria-label={t('profiles.deleteNamed', { name: profile.name })}
                    disabled={busy}
                    onClick={() => setConfirming(profile.id)}
                  >
                    {t('profiles.delete')}
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>

      <form
        className="profiles-new"
        onSubmit={(event) => {
          event.preventDefault()
          void create()
        }}
      >
        <input
          className="profiles-input"
          aria-label={t('profiles.create')}
          placeholder={t('profiles.newPlaceholder')}
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
        />
        <button type="submit" className="profiles-button" disabled={busy}>
          {t('profiles.create')}
        </button>
      </form>

      {notice !== '' ? <p className="profiles-status" role="alert">{notice}</p> : null}
    </section>
  )
}

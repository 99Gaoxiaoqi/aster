/**
 * Pins: pages the user wants one click away, as compact chips at the top of the sidebar list.
 *
 * They used to be a strip of their own under the address bar. That row was 90% empty and read as a
 * second toolbar, so the chips moved into the column that already lists what the user keeps close.
 * A pin is a url plus the title it had when it was pinned. It is **not** a live tab: clicking one opens
 * that page, and closing the tab does not remove the pin. That is the whole difference between a pin and
 * a bookmark is not clear yet, so this file does not pretend otherwise - a pin is a shortcut the user put
 * on the surface they look at all day, and it stays until they remove it.
 *
 * Pinning the current page takes its url from the shell (the only tab list in the app) and its title from
 * the same place. Nothing here decides what a valid url is: `spaces-store.ts` refuses what it cannot
 * reopen, and this component only reports what came back.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useShell } from './store'
import { useTranslate } from './use-i18n'

interface Pin {
  id: string
  url: string
  title: string
}

interface PinsBridge {
  list: () => Promise<Pin[]>
  add: (url: string, title: string) => Promise<Pin | null>
  remove: (id: string) => Promise<boolean>
}

const bridge = (): PinsBridge | undefined => (window.aster as unknown as { pins?: PinsBridge } | undefined)?.pins

export function Pins(): ReactElement | null {
  const t = useTranslate()
  const [pins, setPins] = useState<Pin[]>([])
  const [wired, setWired] = useState(true)
  /** Why the last press did nothing: a duplicate is a different answer from a page the store refuses. */
  const [refused, setRefused] = useState<'already' | 'refused' | null>(null)
  const activeTab = useShell((state) => {
    const found = state.tabs.find((tab) => tab.id === state.activeId)
    return found ?? null
  })

  const refresh = useCallback(async () => {
    const api = bridge()
    if (api === undefined) {
      setWired(false)
      return
    }
    setPins(await api.list())
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // The refusal is a reply to one press, not a new label for the button. Moving to another page
  // clears it, so the button never keeps saying "cannot pin" about a page that is no longer in front.
  useEffect(() => {
    setRefused(null)
  }, [activeTab?.id])

  if (!wired) return null

  const pinCurrent = async (): Promise<void> => {
    if (activeTab === null) return
    // Asked before the store is: "I already have this one" and "this url cannot be pinned" are two
    // different answers, and the bridge returns the same null for both.
    if (pins.some((pin) => pin.url === activeTab.url)) {
      setRefused('already')
      return
    }
    try {
      const created = await bridge()?.add(activeTab.url, activeTab.title)
      // `null` means the store refused the url - a blank tab or something it cannot reopen. Saying so
      // next to the button is better than a button that looks broken, and a refusal is not an error
      // worth a dialog.
      setRefused(created === null ? 'refused' : null)
      await refresh()
    } catch {
      // A store that cannot answer is a refusal with no explanation; the button must not stay silent.
      setRefused('refused')
    }
  }

  const open = (url: string): void => {
    void window.aster.tabs.create({ url, active: true })
  }

  return (
    <div className="sidebar-pins" role="list" aria-label={t('pins.label')}>
      {pins.map((pin) => (
        <span key={pin.id} className="sidebar-pin">
          <button type="button" className="sidebar-pin-open" title={pin.url} onClick={() => open(pin.url)}>
            {pin.title}
          </button>
          <button
            type="button"
            className="sidebar-pin-remove"
            aria-label={t('pins.unpinLabel', { title: pin.title })}
            onClick={() => {
              void bridge()?.remove(pin.id).then(() => refresh())
            }}
          >
            ×
          </button>
        </span>
      ))}
      <button
        type="button"
        className="sidebar-pin-add"
        aria-label={t('pins.pinCurrent')}
        title={t('pins.pinCurrent')}
        data-disabled-reason={activeTab === null ? t('pins.noPage') : undefined}
        disabled={activeTab === null}
        onClick={() => void pinCurrent()}
      >
        <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24">
          <path d="M9 4h6l-1 6 4 4H6l4-4z" />
          <path d="M12 14v6" />
        </svg>
        {t('pins.pinShort')}
      </button>
      {refused === null ? null : (
        <span className="sidebar-pin-note" role="status">
          {refused === 'already' ? t('pins.alreadyPinned') : t('pins.refused')}
        </span>
      )}
    </div>
  )
}

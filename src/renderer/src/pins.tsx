/**
 * Pins: pages the user wants one click away, in a strip under the address bar.
 *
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
  const [refused, setRefused] = useState(false)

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

  if (!wired) return null

  const pinCurrent = async (): Promise<void> => {
    if (activeTab === null) return
    const created = await bridge()?.add(activeTab.url, activeTab.title)
    // `null` means the store refused the url - a blank tab or something it cannot reopen. Saying so once
    // is better than a button that looks broken, and a refusal is not an error worth a dialog.
    setRefused(created === null)
    await refresh()
  }

  const open = (url: string): void => {
    void window.aster.tabs.create({ url, active: true })
  }

  return (
    <div className="pins" role="list" aria-label={t('pins.label')}>
      {pins.map((pin) => (
        <span key={pin.id} className="pin">
          <button type="button" className="pin-open" title={pin.url} onClick={() => open(pin.url)}>
            {pin.title}
          </button>
          <button
            type="button"
            className="pin-remove"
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
        className="pin-add"
        aria-label={t('pins.pinCurrent')}
        disabled={activeTab === null}
        onClick={() => void pinCurrent()}
      >
        {refused ? t('pins.refused') : t('pins.pin')}
      </button>
    </div>
  )
}

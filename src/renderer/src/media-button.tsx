/**
 * What the active page loaded, offered from the address row.
 *
 * The list comes from the main process's response sniffer, not from the page's DOM: a page can play a
 * stream it never put in a `<video>` tag, and a page's own markup is the page's word. Each item offers
 * the qualities its own manifest declared. The button only exists while there is something to save, so
 * an ordinary article does not grow a control that opens an empty list.
 */

import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Download, Film } from 'lucide-react'
import { qualityChoices, type MediaItem, type MediaQuality } from '../../shared/media'
import { useTranslate } from './use-i18n'
import { useExitWhenClosed } from './use-exit-presence'
import { readableError } from './surface-error'

const formatSize = (bytes: number | undefined): string => {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`
}


export function MediaButton({ tabId }: { tabId: number | undefined }): ReactElement | null {
  const t = useTranslate()
  const [items, setItems] = useState<MediaItem[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Three things close the list: the button, a finished download, and a tab switch (the effect below).
  // All of them drop `open`, so the hook is what holds the panel for its fade.
  const panel = useExitWhenClosed<HTMLDivElement>(open, () => setOpen(false), 80)

  useEffect(() => {
    setOpen(false)
    setItems([])
    if (tabId === undefined) return
    let alive = true
    const refresh = (): void => {
      void window.aster.media
        .list(tabId)
        .then((found) => {
          if (alive) setItems(found)
        })
        .catch(() => undefined)
    }
    refresh()
    // The sniffer finds media while the page loads, often after this effect ran. The event says when
    // the tab's list changed; a query made on open would miss a video found a second later.
    const unsubscribe = window.aster.onEvent((event) => {
      if (event.type === 'media' && event.tabId === tabId) refresh()
    })
    return () => {
      alive = false
      unsubscribe()
    }
  }, [tabId])

  if (tabId === undefined || items.length === 0) return null

  const start = (item: MediaItem, quality: MediaQuality): void => {
    const key = `${item.id}:${quality}`
    setBusy(key)
    setError(null)
    void window.aster.media
      .download(tabId, item.id, quality)
      .then((result) => {
        if (!result.ok) setError(result.error ?? t('media.failed', { detail: '' }))
        else setOpen(false)
      })
      .catch((caught: unknown) => setError(readableError(caught)))
      .finally(() => setBusy(null))
  }

  return (
    <div className="media-wrap">
      <button
        aria-expanded={open}
        aria-label={t('chrome.mediaTitle')}
        className={`nav-button media-button${open ? ' on' : ''}`}
        onClick={() => setOpen((value) => !value)}
        title={t('chrome.mediaTitle')}
        type="button"
      >
        <Film aria-hidden="true" size={16} strokeWidth={1.9} />
        <span className="media-count">{items.length}</span>
      </button>
      {panel.mounted ? (
        <div
          aria-label={t('chrome.mediaTitle')}
          className={`media-panel${panel.leaving ? ' leaving' : ''}`} inert={ panel.leaving || undefined }
          onAnimationEnd={panel.onAnimationEnd}
          role="dialog"
        >
          <p className="media-heading">{t('chrome.mediaTitle')}</p>
          <ul className="media-items">
            {items.map((item) => (
              <li className="media-item" key={item.id}>
                <div className="media-line">
                  <span className="media-title" title={item.title}>
                    {item.title}
                  </span>
                  <span className="media-meta">
                    {item.kind === 'file' ? t('media.video') : t('media.stream')}
                    {item.live === true ? ` · ${t('media.live')}` : ''}
                    {item.size !== undefined ? ` · ${formatSize(item.size)}${item.approx === true ? '≈' : ''}` : ''}
                  </span>
                </div>
                {item.drm !== undefined ? (
                  <p className="media-note">{t('media.drm')}</p>
                ) : (
                  <div className="media-choices">
                    {qualityChoices(item).map((quality) => (
                      <button
                        className="media-choice"
                        disabled={busy !== null}
                        key={quality}
                        onClick={() => start(item, quality)}
                        type="button"
                      >
                        <Download aria-hidden="true" size={12} strokeWidth={2} />
                        {quality === 'best'
                          ? t('media.best')
                          : quality === 'audio'
                            ? t('media.audio')
                            : `${quality}p`}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {error !== null ? <p className="media-error">{error}</p> : null}
        </div>
      ) : null}
    </div>
  )
}

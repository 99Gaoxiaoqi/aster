/**
 * The find bar: a row above the page, not a layer on top of it.
 *
 * That distinction is the whole design. The command palette hides the page while it is open, because a
 * modal means "you are not using the page right now". A find bar is the opposite: the text it searches
 * is the thing you must keep looking at, so hiding the page would hide the answer. It therefore takes
 * its own row (the page gets less height) and never calls `setPageHidden`.
 *
 * Visibility lives in the shell store, not in this component, because the keyboard layer opens it from
 * outside: a `useState` inside here would be unreachable from `command-palette.tsx`, and the bar would
 * render but never open.
 *
 * The two bridge calls are named `open`/`close` on `window.aster.find` and are the only part of this
 * file that depends on a channel name somebody else owns. If they are renamed, the rename is visible
 * here and nowhere else - which is why the calls are wrapped in one place instead of sprinkled through
 * the key handler.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { useShell } from './store'
import { useExitWhenClosed } from './use-exit-presence'
import { useTranslate } from './use-i18n'

interface FindResult {
  current: number
  total: number
}

/** The one place this component reaches the preload, so a renamed channel is a one-line change. */
const findApi = () => window.aster.find

const bridge = {
  open: (text: string, forward: boolean, findNext: boolean): void => {
    void findApi().start(text, { forward, findNext })
  },
  close: (): void => {
    void findApi().stop()
  },
  onResult: (listener: (result: FindResult) => void): (() => void) => findApi().onResult(listener),
  /**
   * Whether the other end answers. It does now; the check stays because a bridge that went away would
   * otherwise read as "no matches", which is the same lie as a switch that saves and paints nothing.
   */
  available: (): boolean => typeof findApi()?.start === 'function'
}

import { findBarStatus } from './find-bar-status'

export function FindBar(): ReactElement | null {
  const t = useTranslate()
  const findOpen = useShell((state) => state.findOpen)
  const setFindOpen = useShell((state) => state.setFindOpen)

  const [query, setQuery] = useState('')
  const [result, setResult] = useState<FindResult>({ current: 0, total: 0 })
  /**
   * Three states, not two. `null` means "I have not looked yet" - starting at `true` would let this surface
   * claim the query is wired before anything has been probed, and starting at `false` would flash "not wired"
   * on every open. The message must only ever appear after a real probe said no.
   */
  const [wired, setWired] = useState<boolean | null>(null)
  const input = useRef<HTMLInputElement>(null)

  // Selecting rather than focusing: opening the bar with a query already in it should let the next
  // keystroke replace it, which is what Ctrl+F means in every browser.
  useEffect(() => {
    if (findOpen) input.current?.select()
  }, [findOpen])

  useEffect(() => {
    if (findOpen) return
    setQuery('')
    setResult({ current: 0, total: 0 })
    bridge.close()
  }, [findOpen])

  useEffect(() => {
    // Checked on mount rather than per keystroke: the bridge cannot appear while the window is open, and
    // a value that flips during typing would make the count flicker between "no results" and "not wired".
    setWired(bridge.available())
  }, [])

  useEffect(() => bridge.onResult(setResult), [])

  const search = useCallback(
    (forward: boolean, findNext: boolean) => {
      if (query === '') {
        // An empty query is how you clear the highlight; sending it on would leave the last match
        // marked on a page the user has stopped searching.
        setResult({ current: 0, total: 0 })
        bridge.close()
        return
      }
      bridge.open(query, forward, findNext)
    },
    [query]
  )

  // Escape and the close button both clear `findOpen`; the hook keeps the row for its fade so the
  // page does not reclaim the row on the same frame the bar disappears.
  const bar = useExitWhenClosed<HTMLDivElement>(findOpen, () => setFindOpen(false), 80)

  if (!bar.mounted) return null

  return (
    <div className={`find-bar${bar.leaving ? ' leaving' : ''}`} inert={ bar.leaving || undefined } onAnimationEnd={bar.onAnimationEnd} role="search">
      <input
        ref={input}
        className="find-bar-input"
        type="search"
        aria-label={t('find.label')}
        value={query}
        placeholder={t('find.placeholder')}
        autoFocus
        onChange={(event) => {
          setQuery(event.target.value)
          if (event.target.value !== '') void Promise.resolve().then(() => search(true, false))
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            search(!event.shiftKey, true)
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            bar.requestExit()
          }
        }}
      />
      <span className="find-bar-count" aria-live="polite">
        {(() => {
          const status = findBarStatus(wired, result)
          if (status === 'probing') return ''
          if (status === 'not-wired') return t('find.notWired')
          if (status === 'none') return t('find.none')
          return result.current + ' / ' + result.total
        })()}
      </span>
      <button className="find-bar-button" type="button" aria-label={t('find.previous')} onClick={() => search(false, true)}>
        {t('find.previous')}
      </button>
      <button className="find-bar-button" type="button" aria-label={t('find.next')} onClick={() => search(true, true)}>
        {t('find.next')}
      </button>
      <button className="find-bar-button" type="button" aria-label={t('find.close')} onClick={() => bar.requestExit()}>
        {t('find.close')}
      </button>
    </div>
  )
}

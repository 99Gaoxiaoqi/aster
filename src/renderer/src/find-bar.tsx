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

interface FindResult {
  current: number
  total: number
}

/**
 * The shape this file expects from the preload bridge.
 *
 * Declared here rather than imported from `AsterApi` on purpose: the channel names are the one thing in
 * this component that belongs to somebody else's file, and a local shape keeps the dependency visible
 * as one cast in one place. When `aster:find:*` lands in the preload for real, the cast can go and the
 * interface can move next to the other api types - until then, this file must not pretend to type-check
 * against a field that does not exist yet.
 */
interface FindBridge {
  open: (options: { text: string; forward: boolean; findNext: boolean }) => void | Promise<unknown>
  close: () => void | Promise<unknown>
  onResult: (listener: (result: FindResult) => void) => () => void
}

const findBridge = (): FindBridge | undefined =>
  (window.aster as unknown as { find?: FindBridge } | undefined)?.find

/** One place for the bridge, so a renamed channel is a one-line change. */
const bridge = {
  open: (text: string, forward: boolean, findNext: boolean): void => {
    void findBridge()?.open({ text, forward, findNext })
  },
  close: (): void => {
    void findBridge()?.close()
  },
  onResult: (listener: (result: FindResult) => void): (() => void) => findBridge()?.onResult(listener) ?? (() => undefined),
  /**
   * Whether anything is listening on the other end.
   *
   * This exists because the honest failure of an unbuilt channel is not "no results": the bar would say
   * 无结果 for a query that was never sent anywhere, which is the same lie as a theme switch that saves a
   * value and changes nothing. Until `aster:find:*` exists, the count says so instead of guessing.
   */
  available: (): boolean => findBridge() !== undefined
}

export function FindBar(): ReactElement | null {
  const findOpen = useShell((state) => state.findOpen)
  const setFindOpen = useShell((state) => state.setFindOpen)

  const [query, setQuery] = useState('')
  const [result, setResult] = useState<FindResult>({ current: 0, total: 0 })
  const [wired, setWired] = useState(true)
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

  if (!findOpen) return null

  return (
    <div className="find-bar" role="search">
      <input
        ref={input}
        className="find-bar-input"
        type="search"
        aria-label="在页面中查找"
        value={query}
        placeholder="在页面中查找"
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
            setFindOpen(false)
          }
        }}
      />
      <span className="find-bar-count" aria-live="polite">
        {!wired ? '查找尚未接线' : result.total === 0 ? '无结果' : result.current + ' / ' + result.total}
      </span>
      <button className="find-bar-button" type="button" aria-label="上一个" onClick={() => search(false, true)}>
        上一个
      </button>
      <button className="find-bar-button" type="button" aria-label="下一个" onClick={() => search(true, true)}>
        下一个
      </button>
      <button className="find-bar-button" type="button" aria-label="关闭查找" onClick={() => setFindOpen(false)}>
        关闭
      </button>
    </div>
  )
}

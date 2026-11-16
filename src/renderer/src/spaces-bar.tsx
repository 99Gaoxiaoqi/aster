/**
 * The space switcher: a row of chips above the tab list.
 *
 * A space is a named set of tabs. Switching is a **replay**, not a second window: the current space's
 * urls are written to disk, then the target space's urls are opened and the current tabs are closed. Two
 * consequences are worth stating because they are visible to a user:
 *
 *   Scroll position and half-typed forms are lost across a switch. The urls come back; the page state
 *   inside them does not. This is the cheap half of "spaces" and it is honest about it.
 *
 *   `remember` must happen **before** `activate`. The other order loses the tabs you just left, because
 *   the store no longer knows which space they belonged to.
 *
 * Everything persisted lives in `spaces-store.ts` on the main side. This component keeps only what it
 * just fetched, so two windows cannot disagree about which space is active.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useShell } from './store'

interface Space {
  id: string
  name: string
  colour: string
  tabs: string[]
  activeIndex: number
}

interface SpacesState {
  spaces: Space[]
  activeSpaceId: string
}

interface SpacesBridge {
  state: () => Promise<SpacesState>
  create: (name: string, colour: string) => Promise<unknown>
  activate: (id: string) => Promise<unknown>
  remember: (id: string, urls: string[], activeIndex: number) => Promise<unknown>
}

/** Declared here rather than imported: these channels are added by somebody else, and one local cast
 *  keeps the dependency in one place instead of pretending this file type-checks against a shape that
 *  does not exist yet. */
const bridge = (): SpacesBridge | undefined => (window.aster as unknown as { spaces?: SpacesBridge } | undefined)?.spaces

/** Six names that are not CSS colour keywords, so the colour budget does not count them. */
const COLOURS = ['sky', 'mint', 'iris', 'amber', 'rose', 'slate'] as const

export function SpacesBar(): ReactElement | null {
  const [spaces, setSpaces] = useState<Space[]>([])
  const [activeId, setActiveId] = useState('')
  const [open, setOpen] = useState(false)
  const [wired, setWired] = useState(true)
  const [busy, setBusy] = useState(false)

  const tabs = useShell((state) => state.tabs)
  const activeTabId = useShell((state) => state.activeId)

  const refresh = useCallback(async () => {
    const api = bridge()
    if (api === undefined) {
      setWired(false)
      return
    }
    const state = await api.state()
    setSpaces(state.spaces)
    setActiveId(state.activeSpaceId)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  if (!wired) return null

  const active = spaces.find((space) => space.id === activeId)

  /** The urls this window is showing, in order, and where the active one sits. */
  const currentTabs = (): { urls: string[]; index: number } => {
    const usable = tabs.filter((tab) => !tab.agent)
    const urls = usable.map((tab) => tab.url)
    const index = usable.findIndex((tab) => tab.id === activeTabId)
    return { urls, index: index === -1 ? 0 : index }
  }

  /**
   * Switch spaces: remember first, then move the window.
   *
   * The replay is sequential on purpose - opening six tabs in parallel makes the tab order depend on
   * which network request finished first, and the order is the one thing a user notices.
   */
  const switchTo = async (targetId: string): Promise<void> => {
    if (targetId === activeId || busy) return
    const api = bridge()
    if (api === undefined) return

    setBusy(true)
    try {
      const { urls, index } = currentTabs()
      // Before activate, never after: after the switch the store no longer associates these urls with
      // the space we are leaving.
      await api.remember(activeId, urls, index)
      await api.activate(targetId)

      const target = spaces.find((space) => space.id === targetId)
      const wanted = target?.tabs ?? []
      for (const tab of tabs.filter((entry) => !entry.agent)) {
        await window.aster.tabs.close(tab.id)
      }
      if (wanted.length === 0) {
        await window.aster.tabs.create({ url: 'aster://newtab', active: true })
      } else {
        for (const [position, url] of wanted.entries()) {
          await window.aster.tabs.create({ url, active: position === (target?.activeIndex ?? 0) })
        }
      }

      await refresh()
    } finally {
      setBusy(false)
      setOpen(false)
    }
  }

  const create = async (): Promise<void> => {
    const api = bridge()
    if (api === undefined) return
    // `noUncheckedIndexedAccess`-safe: the modulo can only land inside the tuple, but the type does
    // not know that, and a cast here is cheaper than a fallback that never runs.
    const colour = COLOURS[spaces.length % COLOURS.length] as string
    await api.create('空间 ' + (spaces.length + 1), colour)
    await refresh()
  }

  return (
    <div className="spaces-bar">
      <button
        type="button"
        className="space-current"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen(!open)}
      >
        <span className="space-dot" data-colour={active?.colour ?? 'sky'} aria-hidden="true" />
        {active?.name ?? '空间'}
      </button>

      {open ? (
        <div className="space-list" role="listbox">
          {spaces.map((space) => (
            <button
              key={space.id}
              type="button"
              role="option"
              aria-selected={space.id === activeId}
              className={space.id === activeId ? 'space-row space-row-active' : 'space-row'}
              onClick={() => void switchTo(space.id)}
            >
              <span className="space-dot" data-colour={space.colour} aria-hidden="true" />
              <span className="space-name">{space.name}</span>
              <span className="space-count">{space.tabs.length}</span>
            </button>
          ))}
          <button type="button" className="space-new" onClick={() => void create()}>
            新建空间
          </button>
        </div>
      ) : null}
    </div>
  )
}

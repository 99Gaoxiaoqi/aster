/**
 * The space switcher: a row of chips above the sidebar.
 *
 * A space is a named group of tabs. This component owns no state of its own beyond what it just fetched -
 * which space is active, and the list itself, live in `spaces-store.ts` on the main side. That split is
 * deliberate: a component that kept its own copy would disagree with disk the first time two windows
 * touched the same space, and the disagreement would look like "my tabs vanished" rather than "two
 * sources of truth".
 *
 * The bridge is optional. If `aster:spaces:*` is not wired yet the bar renders nothing at all, rather
 * than an empty row or a spinner that never ends - an absent feature should be absent, not broken-looking.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

interface Space {
  id: string
  name: string
  colour: string
  tabs: string[]
  activeIndex: number
}

interface SpacesBridge {
  list: () => Promise<{ spaces: Space[]; activeSpaceId: string }>
  create: (name: string) => Promise<Space | null>
  rename: (id: string, name: string) => Promise<Space | null>
  remove: (id: string) => Promise<boolean>
  activate: (id: string) => Promise<string | null>
}

/**
 * The bridge shape, declared here rather than imported from `AsterApi`: these channels are added by
 * somebody else, and a local cast keeps the dependency in one place instead of pretending this file
 * type-checks against fields that do not exist yet.
 */
const bridge = (): SpacesBridge | undefined => (window.aster as unknown as { spaces?: SpacesBridge } | undefined)?.spaces

export function SpacesBar(): ReactElement | null {
  const [spaces, setSpaces] = useState<Space[]>([])
  const [activeId, setActiveId] = useState('')
  const [wired, setWired] = useState(true)

  const refresh = useCallback(async () => {
    const api = bridge()
    if (api === undefined) {
      setWired(false)
      return
    }
    const state = await api.list()
    setSpaces(state.spaces)
    setActiveId(state.activeSpaceId)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  if (!wired) return null

  const activate = (id: string): void => {
    void bridge()?.activate(id).then(() => refresh())
  }

  const create = (): void => {
    void bridge()?.create('').then(() => refresh())
  }

  return (
    <div className="spaces-bar" role="tablist" aria-label="Spaces">
      {spaces.map((space) => (
        <button
          key={space.id}
          type="button"
          role="tab"
          aria-selected={space.id === activeId}
          className={space.id === activeId ? 'space-chip space-chip-active' : 'space-chip'}
          data-colour={space.colour}
          title={space.name}
          onClick={() => activate(space.id)}
        >
          {space.name}
        </button>
      ))}
      <button type="button" className="space-add" aria-label="New space" onClick={create}>
        +
      </button>
    </div>
  )
}

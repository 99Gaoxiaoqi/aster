import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import { actionById, type ActionId } from '../../shared/actions'
import { useAction } from './command-palette'
import { addToolbarId, normalizeToolbarIds, removeToolbarId } from './toolbar-order'

/**
 * The sidebar toolbar: a row of buttons that runs existing actions.
 *
 * The bar holds action ids rather than button definitions, so "what can be pinned" is answered by
 * `ACTIONS` and nowhere else. A second list of buttons would be the same fact written twice, and the
 * one that goes stale is always the one nobody is looking at.
 *
 * The bridge is optional on purpose: the toolbar channels are added by their owner, and until they
 * land the bar still renders and still runs actions - it just cannot remember what was pinned. That
 * degrades in the direction a user can see ("my pin did not survive"), rather than silently
 * pretending to save.
 */
const DEFAULT_PINNED: string[] = ['tabs:create', 'history:open', 'settings:open']

/** Ids that may be pinned: any action with a label, which is all of them. */
const knownIds = (): Set<string> => {
  const ids = new Set<string>()
  for (const id of ['tabs:create', 'tabs:close', 'tabs:reopen', 'history:open', 'settings:open', 'palette:open'] as const) {
    if (actionById(id) !== undefined) ids.add(id)
  }
  return ids
}

export function SidebarToolbar(): ReactElement {
  const run = useAction()
  const [pinned, setPinned] = useState<string[]>(DEFAULT_PINNED)
  const known = useMemo(knownIds, [])

  useEffect(() => {
    let mounted = true
    void window.aster.toolbar?.list?.().then((ids) => {
      if (!mounted || !Array.isArray(ids)) return
      // A stored list may name actions that no longer exist; normalising here means the bar never
      // renders a button that does nothing.
      setPinned(normalizeToolbarIds(ids, known))
    }).catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [known])

  const commit = (next: string[]): void => {
    setPinned(next)
    void window.aster.toolbar?.reorder?.(next).catch(() => undefined)
  }

  const toggle = (id: string): void => {
    const next = pinned.includes(id) ? removeToolbarId(pinned, id) : addToolbarId(pinned, id, known)
    commit(next)
  }

  return (
    <div className="sidebar-toolbar" role="toolbar" aria-label="侧栏工具栏">
      {pinned.map((id) => {
        const action = actionById(id as ActionId)
        if (action === undefined) return null
        return (
          <button
            key={id}
            type="button"
            className="icon-button"
            title={action.label}
            aria-label={action.label}
            onClick={() => run(id as ActionId)}
            onContextMenu={(event) => {
              event.preventDefault()
              toggle(id)
            }}
          >
            {action.label.slice(0, 1)}
          </button>
        )
      })}
    </div>
  )
}


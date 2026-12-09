import { createElement, useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'

import { ACTIONS, actionById, actionLabel } from '../../shared/actions'
import { DEFAULT_TOOLBAR_PINS, FIXED_TOOLBAR_ENTRIES, FIXED_TOOLBAR_IDS } from '../../shared/toolbar'
import type { ActionId } from '../../shared/actions'
import { ACTION_ICONS } from './action-icons'
import { useAction } from './command-palette'
import { useExitWhenClosed } from './use-exit-presence'
import { useShell } from './store'
import { useLanguage, useTranslate } from './use-i18n'
import { TOOLBAR_LIMIT, addToolbarId, moveToolbarId, normalizeToolbarIds, removeToolbarId, withoutFixedIds } from './toolbar-order'

/**
 * The sidebar toolbar: a row of buttons that runs existing actions.
 *
 * The bar holds action ids rather than button definitions, so "what can be pinned" is answered by
 * `ACTIONS` and nowhere else. A second list of buttons would be the same fact written twice, and the
 * one that goes stale is always the one nobody is looking at.
 *
 * What the bar remembers lives in main (`main/toolbar-store.ts`), not in this component: a pin is a fact
 * about the profile, and `useState` loses it at the next launch - which is the defect this now answers.
 * The bar still draws what it is given; main decides what is storable, and every call answers with the
 * list that is now on disk.
 */
/**
 * The default list and the fixed pair are schema, not presentation, so they live in `shared/toolbar.ts`
 * where main reads the same two facts. `FIXED` stays a name in this file because the JSX below reads
 * better with it.
 */
const FIXED = FIXED_TOOLBAR_ENTRIES
const FIXED_IDS = FIXED_TOOLBAR_IDS

/** Every action may be pinned; the label is what the button shows and what a screen reader reads. */
const knownIds = (): Set<string> => new Set(ACTIONS.map((action) => action.id))

export function SidebarToolbar(): ReactElement {
  const run = useAction()
  const [pinned, setPinned] = useState<string[]>(() => [...DEFAULT_TOOLBAR_PINS])
  const [choosing, setChoosing] = useState(false)
  const [dragging, setDragging] = useState<number | null>(null)
  const known = useMemo(knownIds, [])
  // Extension buttons come from main, not from the action list: what is pinned is a fact about the
  // extension store, and the buttons are the library's `<browser-action>` elements.
  const [extensionIds, setExtensionIds] = useState<string[]>([])
  const [extensionTab, setExtensionTab] = useState(-1)
  const [extensionPartition, setExtensionPartition] = useState<string | null>(null)
  /** Bumped after the action state is fetched, so the elements remount and draw it. */
  const [extensionGeneration, setExtensionGeneration] = useState(0)

  useEffect(() => {
    let mounted = true
    void window.aster.toolbar
      .list()
      .then((ids) => {
        if (!mounted || !Array.isArray(ids)) return
        // A stored list may name actions that no longer exist; normalising here means the bar never
        // renders a button that does nothing. Fixed ids are dropped first: older profiles pinned the
        // history button before it moved to the front of the bar.
        setPinned(normalizeToolbarIds(withoutFixedIds(ids, FIXED_IDS), known))
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [known])

  useEffect(() => {
    let mounted = true
    const refresh = (): void => {
      void window.aster.extensions
        ?.toolbar?.()
        .then(async (state) => {
          if (!mounted || state === undefined) return
          setExtensionIds(state.pinned)
          setExtensionTab(state.tabId)
          setExtensionPartition(state.partition)
          // A standalone <browser-action> never fetches its action: only the list element does, and
          // this strip draws individual buttons. Fetch once into the element's cache, then remount so
          // each connected button reads its title, icon and badge.
          const api = (window as unknown as { browserAction?: { getState: (partition: string) => Promise<unknown> } })
            .browserAction
          if (api !== undefined && state.pinned.length > 0) {
            await api.getState(state.partition ?? '_self').catch(() => undefined)
            if (mounted) setExtensionGeneration((value) => value + 1)
          }
        })
        .catch(() => undefined)
    }
    refresh()
    // Pinning happens on the settings page and the active tab changes constantly; both arrive as
    // events, and the strip redraws from the same read the first render used.
    const off = window.aster.onEvent?.((event) => {
      if (event.type === 'extensions' || event.type === 'tabs') refresh()
    })
    return () => {
      mounted = false
      off?.()
    }
  }, [])

  // Both are used by `commit` below (the toast text and the button labels), so they are read first.
  const t = useTranslate()
  const language = useLanguage()

  /**
   * Draw the change immediately, then let main decide what is actually stored.
   *
   * The optimistic draw is what makes a pin feel instant, but it is a promise: if the write fails, the
   * bar goes back to the list it had, and a toast says why. Leaving the button up would be the same lie
   * as the old `useState` - "it looks pinned" while the next launch disagrees.
   *
   * The request is built from the id, not from the drawn list, wherever the operation has an id form:
   * a pin that arrives while another pin is still in flight is answered by main against the file, so
   * the result cannot depend on which render the click happened to see.
   */
  const commit = (draw: string[], request: () => Promise<string[]>): void => {
    const previous = pinned
    setPinned(draw)
    void request()
      .then((saved) => {
        setPinned(saved)
      })
      .catch(() => {
        setPinned(previous)
        useShell.getState().showToast(t('toolbar.saveFailed'))
      })
  }

  const pin = (id: string): void => {
    commit(addToolbarId(pinned, id, known), () => window.aster.toolbar.pin(id))
    setChoosing(false)
  }

  const unpin = (id: string): void => {
    commit(removeToolbarId(pinned, id), () => window.aster.toolbar.unpin(id))
  }

  // Actions that could still be added, in the order `ACTIONS` lists them.
  const available = ACTIONS.filter((action) => !pinned.includes(action.id) && !FIXED_IDS.has(action.id))
  const full = pinned.length >= TOOLBAR_LIMIT
  // The add menu's every close path (a pin, the button again, the bar filling up) goes through
  // `choosing`; the presence hook keeps the panel mounted for its 80ms fade after that flag drops.
  const menuOpen = choosing && !full
  const menu = useExitWhenClosed<HTMLDivElement>(menuOpen, () => setChoosing(false), 80)

  return (
    <div className="sidebar-toolbar" role="toolbar" aria-label={t('toolbar.label')}>
      {FIXED.map(({ id, labelKey }) => {
        const Icon = ACTION_ICONS[id]
        const label = t(labelKey)
        return (
          <button
            key={id}
            type="button"
            className="icon-button"
            title={label}
            aria-label={label}
            data-fixed-action={id}
            onClick={() => run(id)}
          >
            {Icon === undefined ? (
              <span className="toolbar-glyph" aria-hidden="true">
                {label.slice(0, 1)}
              </span>
            ) : (
              <Icon aria-hidden="true" className="toolbar-icon" size={16} strokeWidth={1.5} />
            )}
          </button>
        )
      })}
      {/* The line that says "these two are not yours to move": everything after it is a pin. */}
      <span className="toolbar-divider" aria-hidden="true" />
      {pinned.map((id) => {
        const action = actionById(id as ActionId)
        if (action === undefined) return null
        const Icon = ACTION_ICONS[action.id]
        return (
          <button
            key={id}
            type="button"
            className="icon-button"
            title={`${actionLabel(action, language)} · ${t('toolbar.unpinHint')}`}
            aria-label={actionLabel(action, language)}
            draggable
            onDragStart={() => setDragging(pinned.indexOf(id))}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              if (dragging === null) return
              const target = pinned.indexOf(id)
              if (target !== dragging) {
                const next = moveToolbarId(pinned, dragging, target)
                commit(next, () => window.aster.toolbar.reorder(next))
              }
              setDragging(null)
            }}
            onDragEnd={() => setDragging(null)}
            onClick={() => run(id as ActionId)}
            onContextMenu={(event) => {
              event.preventDefault()
              unpin(id)
            }}
          >
            {Icon === undefined ? (
              <span className="toolbar-glyph" aria-hidden="true">{actionLabel(action, language).slice(0, 1)}</span>
            ) : (
              <Icon aria-hidden="true" className="toolbar-icon" size={16} strokeWidth={1.5} />
            )}
          </button>
        )
      })}

      {extensionIds.length > 0 ? <span className="toolbar-divider" aria-hidden="true" /> : null}
      {extensionIds.map((id) =>
        createElement('button', {
          key: `extension-${id}-${extensionGeneration}`,
          is: 'browser-action',
          id,
          className: 'extension-action',
          tab: String(extensionTab),
          ...(extensionPartition === null ? {} : { partition: extensionPartition })
        } as unknown as Record<string, unknown>)
      )}

      <button
        type="button"
        className="icon-button"
        title={full ? t('toolbar.full', { limit: TOOLBAR_LIMIT }) : t('toolbar.add')}
        aria-label={t('toolbar.add')}
        aria-expanded={choosing}
        data-disabled-reason={full ? t('toolbar.full', { limit: TOOLBAR_LIMIT }) : undefined}
        disabled={full}
        onClick={() => setChoosing((open) => !open)}
      >
        +
      </button>

      {/* Only `mounted` gates the render: `!full` in here would unmount the menu in the same pass
          that opens it, skipping the 80ms fade whenever the toolbar just filled up. */}
      {menu.mounted ? (
        <div
          className={`toolbar-menu${menu.leaving ? ' leaving' : ''}`}
          onAnimationEnd={menu.onAnimationEnd}
          role="menu"
        >
          {available.map((action) => (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              className="toolbar-menu-item"
              onClick={() => pin(action.id)}
            >
              {actionLabel(action, language)}
            </button>
          ))}
          {available.length === 0 ? <span className="toolbar-menu-empty">{t('toolbar.empty')}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

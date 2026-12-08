import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ActionId } from '../../shared/actions'
import { useExitPresence } from './use-exit-presence'
import { useTranslate } from './use-i18n'
import { pageRect, type PageRect } from './page-rect'
import {
  EMPTY_MENU_CONTEXT,
  type MenuContext,
  type MenuItem,
  menuItemsFor
} from '../../shared/context-menu'

/**
 * The tab strip's right-click menu.
 *
 * This one is drawn rather than native. The tab strip is app chrome painted by this renderer, so a
 * native popup would open over whichever window owns the coordinates - and a menu that appears on
 * the wrong window is worse than no menu. The other three kinds belong to a WebContentsView and are
 * native, in `src/main/context-menu.ts`.
 *
 * Both sides walk the same rows: `menuItemsFor(kind, context)` in `shared/context-menu.ts`. A label
 * here is a label in the page menu, and an id here is a row in `ACTIONS`.
 */

interface Point {
  readonly x: number
  readonly y: number
}

const MENU_WIDTH = 208

/**
 * Keeps the menu inside the window. A menu opened near the right or bottom edge would otherwise be
 * clipped, and the rows under the cursor are the ones the user aimed at.
 */
export const place = (
  point: Point,
  width: number,
  rows: number,
  viewport: { width: number; height: number },
  keepOut: PageRect | null = null
): Point => {
  const height = rows * 28 + 16
  // The menu opens in the sidebar column, and 208px fits inside it: the page's left edge is the real
  // right-hand limit, because a menu that crosses into the page's rectangle is painted under the page
  // view and the rows near that edge cannot be clicked. The window edge still applies - whichever is
  // smaller wins.
  const rightLimit = keepOut === null ? viewport.width - 4 : Math.min(viewport.width - 4, keepOut.left - 4)
  const x = Math.max(4, Math.min(point.x, rightLimit - width))
  const y = Math.max(4, Math.min(point.y, viewport.height - height - 4))
  return { x, y }
}

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  height: 28,
  padding: '0 8px',
  border: 0,
  borderRadius: 'var(--radius-sm)',
  background: 'transparent',
  color: 'var(--ink)',
  fontSize: 'calc(13px * var(--font-scale))',
  textAlign: 'left',
  width: '100%'
}

const keyStyle: React.CSSProperties = {
  color: 'var(--ink-faint)',
  fontSize: 'calc(12px * var(--font-scale))'
}

/**
 * One menu. Presentational on purpose: it knows rows, geometry and keys, and nothing about tabs.
 */
export function ContextMenu({ items, point, onPick, onClose }: {
  items: readonly MenuItem[]
  point: Point
  onPick: (item: MenuItem) => void
  onClose: () => void

}): React.JSX.Element | null {
  const t = useTranslate()
  const menuRef = useRef<HTMLDivElement | null>(null)
  // Leaving keeps the menu on screen for the 80ms fade; every close path below asks for the exit
  // instead of unmounting directly, and `animationend` (or the hook's fallback) calls onClose.
  const { leaving, requestExit, onAnimationEnd } = useExitPresence<HTMLDivElement>(onClose, 80, `${point.x}:${point.y}`)
  const firstEnabled = useMemo(() => items.findIndex((item) => (item.kind === 'role' ? item.enabled : true)), [items])
  const [active, setActive] = useState(firstEnabled)

  const enabled = useCallback((index: number): boolean => {
    const item = items[index]
    if (item === undefined) return false
    // Both action and role rows carry an `enabled` decision from the shared model. Reading only the role's
    // made every greyed tab action clickable in this menu - and one of them now changes where a tab lives.
    return item.kind === 'action' || item.kind === 'role' ? item.enabled : true
  }, [items])

  const step = useCallback(
    (direction: 1 | -1): void => {
      if (items.length === 0) return
      let next = active
      for (let i = 0; i < items.length; i += 1) {
        next = (next + direction + items.length) % items.length
        if (enabled(next)) break
      }
      setActive(next)
    },
    [active, enabled, items.length]
  )

  useEffect(() => {
    // A second right-click while a menu is open re-renders this component rather than remounting it,
    // so the cursor has to be put back on the new menu's first enabled row. Without this, Enter runs
    // the row that happened to be highlighted in the previous menu.
    setActive(firstEnabled)
  }, [firstEnabled, point.x, point.y])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // The menu is already leaving: it owes no more answers, and Enter during the fade would run
      // the row a second time.
      if (leaving) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        requestExit()
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        step(1)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        step(-1)
        return
      }
      if (event.key === 'Enter') {
        const item = items[active]
        if (item !== undefined && enabled(active)) {
          event.preventDefault()
          onPick(item)
          requestExit()
        }
      }
    }

    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, enabled, items, leaving, onPick, requestExit, step])

  useEffect(() => {
    const onPointer = (event: PointerEvent): void => {
      if (menuRef.current !== null && event.target instanceof Node && menuRef.current.contains(event.target)) return
      requestExit()
    }
    // The menu is positioned in viewport coordinates, so any scroll or resize leaves it pointing at
    // the wrong row. Closing is the honest response: a menu that moved with the page would need to
    // know which container scrolled.
    const onMove = (): void => requestExit()
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
  }, [requestExit])

  if (items.length === 0) return null

  const keepOut = pageRect()
  const { x, y } = place(
    point,
    MENU_WIDTH,
    items.length,
    { width: window.innerWidth, height: window.innerHeight },
    keepOut
  )

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('menu.label')}
      className={`context-menu${leaving ? ' leaving' : ''}`}
      inert={leaving || undefined}
      onAnimationEnd={onAnimationEnd}
      style={{
        position: 'fixed',
        left: x,
        top: y,
        width: MENU_WIDTH,
        padding: 8,
        border: '1px solid var(--separator)',
        borderRadius: 'var(--radius-md)',
        background: 'var(--surface)',
        boxShadow: 'var(--shadow-deep)',
        zIndex: 40
      }}
    >
      {items.map((item, index) => {
        const isEnabled = enabled(index)
        return (
          <div key={item.kind + ':' + String(index)}>
            {item.separated ? <div style={{ height: 1, margin: '4px 0', background: 'var(--separator)' }} /> : null}
            <button
              type="button"
              role="menuitem"
              aria-disabled={!isEnabled}
              disabled={!isEnabled}
              onPointerEnter={() => setActive(index)}
              onClick={() => {
                if (!isEnabled || leaving) return
                onPick(item)
                requestExit()
              }}
              title={!isEnabled && item.kind === 'action' && item.reason !== null ? t(item.reason) : undefined}
              style={{
                ...rowStyle,
                background: index === active && isEnabled ? 'var(--hover)' : 'transparent',
                opacity: isEnabled ? 1 : 0.45
              }}
            >
              <span>{item.label}</span>
              {item.kind === 'action' && item.accelerator !== null ? <span style={keyStyle}>{item.accelerator}</span> : null}
            </button>
          </div>
        )
      })}
    </div>
  )
}

/** What the tab row knows, in the shape the shared model expects. `tab` is a `TabInfo`. */
export const tabMenuContext = (tab: {
  agent: boolean
  agentOwned?: boolean
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  pinned?: boolean
}): MenuContext => ({
  hasTab: true,
  isActive: false,
  ownership: tab.agent ? 'agent' : 'user',
  // `agentOwned` is the origin, and it survives a takeover, so it alone decides "hand back".
  originAgent: tab.agentOwned === true || tab.agent,
  canGoBack: tab.canGoBack,
  canGoForward: tab.canGoForward,
  loading: tab.loading,
  pinned: tab.pinned === true,
  linkUrl: '',
  selectionText: ''
})

export interface TabMenuState {
  readonly tabId: number
  readonly point: Point
  readonly context: MenuContext
}

/**
 * Opens the tab menu from a `contextmenu` event. Kept as a hook so every tab row shares one menu
 * instance: two rows each rendering their own would let two menus open at once.
 */
export const useTabContextMenu = (): {
  menu: TabMenuState | null
  open: (event: React.MouseEvent, state: Omit<TabMenuState, 'point'>) => void
  close: () => void
  items: MenuItem[]
} => {
  const [menu, setMenu] = useState<TabMenuState | null>(null)

  const open = useCallback((event: React.MouseEvent, state: Omit<TabMenuState, 'point'>): void => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({ ...state, point: { x: event.clientX, y: event.clientY } })
  }, [])

  const close = useCallback((): void => setMenu(null), [])

  const items = useMemo(() => (menu === null ? [] : menuItemsFor('tab', menu.context)), [menu])

  return { menu, open, close, items }
}

export const runTabItem = (
  item: MenuItem,
  tabId: number,
  run: (id: ActionId, target: { tabId: number }) => void
): void => {
  if (item.kind === 'action') run(item.id, { tabId })
}

export interface GroupMenuState {
  readonly groupId: string
  readonly point: Point
  readonly context: MenuContext
}

/**
 * The group header's menu. Same component and same shared rows as the tab menu; the only difference is
 * that a row's target is a group id instead of a tab id. A group menu without a group cannot exist, so
 * the hook is opened with one and there is no "no target" state to draw.
 */
export const useGroupContextMenu = (): {
  menu: GroupMenuState | null
  open: (event: React.MouseEvent, groupId: string) => void
  close: () => void
  items: MenuItem[]
} => {
  const [menu, setMenu] = useState<GroupMenuState | null>(null)

  const open = useCallback((event: React.MouseEvent, groupId: string): void => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({ groupId, point: { x: event.clientX, y: event.clientY }, context: EMPTY_MENU_CONTEXT })
  }, [])

  const close = useCallback((): void => setMenu(null), [])
  const items = useMemo(() => (menu === null ? [] : menuItemsFor('group', menu.context)), [menu])

  return { menu, open, close, items }
}

export const runGroupItem = (
  item: MenuItem,
  groupId: string,
  run: (id: ActionId, target: { groupId: string }) => void
): void => {
  if (item.kind === 'action') run(item.id, { groupId })
}

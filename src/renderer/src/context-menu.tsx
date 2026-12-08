import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { translated, type ActionId } from '../../shared/actions'
import { acceleratorText } from '../../shared/accelerator'
import { useExitPresence } from './use-exit-presence'
import { useLanguage, useTranslate } from './use-i18n'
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

/**
 * The narrowest a menu ever is.
 *
 * 208 was a fixed width, and the reason labels wrapped onto a second line while the row stayed 28px high,
 * so the second line was painted over the next row. A menu sizes to its content where it has room - which is
 * what makes a fixed accelerator column possible. The *upper* bound is not a constant of this menu's own:
 * it belongs to the sidebar, so it comes from `menuBounds` below.
 */
const MENU_MIN_WIDTH = 208

/** The size the menu actually came out as, measured after it was laid out. */
export interface MenuSize {
  width: number
  height: number
}

/** Where the menu may reach, and the widest it may be given that edge. */
export interface MenuBounds {
  /** The rightmost x the menu's own right edge may occupy. */
  rightLimit: number
  /** The width ceiling that follows: everything left of the limit, minus the 4px the menu keeps as a margin. */
  maxWidth: number
}

/**
 * The one place that decides how far right a menu may go.
 *
 * The sidebar owns that number, not the menu: the page's left edge is a keep-out rectangle, because a menu
 * crossing into it is painted under the page view and those rows cannot be clicked. `place` and the width
 * ceiling both read it from here, so a sidebar that changes width moves both instead of leaving a second
 * hard-coded 244 behind - the mistake the peek card made with its own width.
 */
export const menuBounds = (viewport: { width: number; height: number }, keepOut: PageRect | null = null): MenuBounds => {
  const rightLimit = keepOut === null ? viewport.width - 4 : Math.min(viewport.width - 4, keepOut.left - 4)
  // 4px is what `place` keeps clear at the left; the rest is what a menu may occupy.
  return { rightLimit, maxWidth: Math.max(MENU_MIN_WIDTH, rightLimit - 8) }
}

/**
 * Keeps the menu inside the window. A menu opened near the right or bottom edge would otherwise be
 * clipped, and the rows under the cursor are the ones the user aimed at.
 *
 * `size` is measured, never estimated: `rows * 28 + 16` was wrong by 27px on a ten-row menu because it
 * ignored the separators and the border, and an estimate that is close is indistinguishable from one that
 * is right until the menu sits at the bottom edge and the last row is cut off.
 */
export const place = (
  point: Point,
  size: MenuSize,
  viewport: { width: number; height: number },
  keepOut: PageRect | null = null
): Point => {
  const { width, height } = size
  // The menu opens in the sidebar column: the page's left edge is the real right-hand limit, because a menu
  // that crosses into the page's rectangle is painted under the page view and the rows near that edge cannot
  // be clicked. The window edge still applies - whichever is smaller wins.
  const { rightLimit } = menuBounds(viewport, keepOut)
  const x = Math.max(4, Math.min(point.x, rightLimit - width))
  const y = Math.max(4, Math.min(point.y, viewport.height - height - 4))
  return { x, y }
}

const rowStyle: React.CSSProperties = {
  // The row is a subgrid of the menu's two columns, so every accelerator starts at the same x: the column
  // is as wide as the widest accelerator in *this* menu, measured by layout rather than guessed at, and the
  // label column is therefore the same width on every row.
  gridColumn: '1 / -1',
  display: 'grid',
  gridTemplateColumns: 'subgrid',
  columnGap: 8,
  alignItems: 'center',
  minHeight: 28,
  padding: '0 8px',
  border: 0,
  borderRadius: 'var(--radius-sm)',
  background: 'transparent',
  color: 'var(--ink)',
  fontSize: 'calc(13px * var(--font-scale))',
  textAlign: 'left',
  width: '100%',
  boxSizing: 'border-box'
}

/**
 * One line per row, and the label gives way rather than the row.
 *
 * A menu row is not a paragraph: every platform draws menus with each item on one line and drops the tail
 * of a label that cannot fit. Wrapping was how a second line got painted over the row below, because the
 * row's height was fixed - and a menu that grows to three lines per item stops being a menu.
 */
const labelStyle: React.CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
}

const keyStyle: React.CSSProperties = {
  color: 'var(--ink-faint)',
  fontSize: 'calc(12px * var(--font-scale))',
  whiteSpace: 'nowrap',
  textAlign: 'right'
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
  const language = useLanguage()
  const menuRef = useRef<HTMLDivElement | null>(null)
  // Leaving keeps the menu on screen for the 80ms fade; every close path below asks for the exit
  // instead of unmounting directly, and `animationend` (or the hook's fallback) calls onClose.
  const { leaving, requestExit, onAnimationEnd } = useExitPresence<HTMLDivElement>(onClose, 80, `${point.x}:${point.y}`)
  const firstEnabled = useMemo(() => items.findIndex((item) => (item.kind === 'role' ? item.enabled : true)), [items])
  const [active, setActive] = useState(firstEnabled)
  /**
   * The menu's real size, taken after layout.
   *
   * `place` used to compute the height as `rows * 28 + 16`, which was 27px short on a ten-row menu: it
   * counted neither the separators nor the border. A box that has to fit above the bottom edge cannot be
   * positioned from an estimate - this is the same lesson as the peek card's height, one surface over.
   * The first render is laid out but invisible, so the measurement never reaches the screen.
   */
  // Keyed to the row list it measured: a second right-click replaces the rows and this component is reused,
  // so a size measured for the previous menu must not position the new one even for a frame.
  const [measured, setMeasured] = useState<{ rows: readonly MenuItem[]; size: MenuSize } | null>(null)
  const size = measured !== null && measured.rows === items ? measured.size : null
  useLayoutEffect(() => {
    const element = menuRef.current
    if (element === null) return
    // The border box as the compositor will paint it, rounded *up*. `getBoundingClientRect` because the grid
    // makes the menu 236.23px wide, not 236: `offsetWidth` rounds to the nearest integer, so positioning by it
    // leaves a fraction of the menu past the limit - measured in the window at 0.23px, which is enough to put
    // the edge of the menu inside the page rectangle. Reserving the ceiling of the real box keeps `place`'s
    // promise true to the pixel, on the right edge and on the bottom one.
    const box = element.getBoundingClientRect()
    const next = { width: Math.ceil(box.width), height: Math.ceil(box.height) }
    setMeasured((previous) =>
      previous !== null && previous.rows === items && previous.size.width === next.width && previous.size.height === next.height
        ? previous
        : { rows: items, size: next }
    )
  }, [items])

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
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  // The width ceiling comes from the same limit `place` clamps to, so a narrower sidebar narrows the menu
  // instead of leaving it 244 wide with its right edge inside the page.
  const bounds = menuBounds(viewport, keepOut)
  // Until the menu has been measured there is nothing honest to position it by, so the first pass is laid
  // out at the origin and hidden - a layout effect runs before paint, so nobody sees it there.
  const position = size === null ? null : place(point, size, viewport, keepOut)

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
        left: position?.x ?? 0,
        top: position?.y ?? 0,
        visibility: position === null ? 'hidden' : 'visible',
        // Sized by its content between these two: 208 is the narrowest a menu may be, 244 the widest the
        // sidebar allows, and inside that range the accelerator column decides how much the labels get.
        width: 'max-content',
        minWidth: MENU_MIN_WIDTH,
        maxWidth: bounds.maxWidth,
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) max-content',
        alignItems: 'center',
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
          // `display: contents` so the separator and the row are children of the menu's grid, which is what
          // lets a row be a subgrid of it and share the accelerator column.
          <div key={item.kind + ':' + String(index)} style={{ display: 'contents' }}>
            {item.separated ? (
              <div
                style={{
                  gridColumn: '1 / -1',
                  height: 1,
                  margin: '4px 0',
                  background: 'var(--separator)'
                }}
              />
            ) : null}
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
              <span style={labelStyle}>{translated(item.label, language)}</span>
              {item.kind === 'action' && item.accelerator !== null ? (
                <span style={keyStyle}>{acceleratorText(item.accelerator)}</span>
              ) : null}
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

/**
 * Which tabs the sidebar has picked with Ctrl and Shift.
 *
 * The browser's tab strip is the one place a click already means something (activate), so selection has
 * to be stated apart from it: a plain click replaces the selection, Ctrl toggles one, Shift takes the
 * run between the anchor and the clicked row. The rule lives here, not in the component, because it is
 * the part worth testing and because closing must see exactly the same list the reader sees.
 */

export interface TabSelection {
  /** In the order the sidebar draws them; that order is also what reopening restores. */
  readonly ids: readonly number[]
  /** The row a Shift-click measures from. Null after a plain click elsewhere. */
  readonly anchor: number | null
}

export type TabPickMode = 'replace' | 'toggle' | 'range'

export const EMPTY_SELECTION: TabSelection = { ids: [], anchor: null }

/**
 * The selection after one click.
 *
 * `order` is the visible tab order, ids only. A clicked id that is not in it (an agent tab, a row that
 * was just removed) yields an empty selection rather than a selection nobody can see.
 */
export const pickTab = (
  selection: TabSelection,
  clicked: number,
  order: readonly number[],
  mode: TabPickMode
): TabSelection => {
  if (!order.includes(clicked)) return EMPTY_SELECTION

  if (mode === 'replace') return { ids: [clicked], anchor: clicked }

  if (mode === 'toggle') {
    const picked = new Set(selection.ids)
    if (picked.has(clicked)) picked.delete(clicked)
    else picked.add(clicked)
    return { ids: order.filter((id) => picked.has(id)), anchor: clicked }
  }

  const anchor = selection.anchor !== null && order.includes(selection.anchor) ? selection.anchor : clicked
  const from = order.indexOf(anchor)
  const to = order.indexOf(clicked)
  const [low, high] = from <= to ? [from, to] : [to, from]
  return { ids: order.slice(low, high + 1), anchor }
}

/** The tabs to close for Ctrl+W: the picked ones, or the tab in front when nothing is picked. */
export const tabsToClose = (selection: readonly number[], activeId: number | null): number[] =>
  selection.length > 0 ? [...selection] : activeId === null ? [] : [activeId]

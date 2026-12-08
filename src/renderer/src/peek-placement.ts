/**
 * Where the tab preview's top edge goes.
 *
 * The card is pinned to the sidebar column horizontally (`styles.css`), so the tab only decides how far
 * down it sits. That one decision can still be wrong in one direction: the last tab in the column is
 * against the window's foot, and aligning to its top edge put the card's bottom below the window where
 * nothing can be read. This is the same mistake as the horizontal one it replaced - a position taken from
 * the anchor alone, with nobody minding the window's edges.
 */
export const clampPeekTop = (anchorTop: number, cardHeight: number, viewportHeight: number, margin = 8): number => {
  const highest = Math.max(margin, viewportHeight - cardHeight - margin)
  return Math.max(margin, Math.min(anchorTop, highest))
}

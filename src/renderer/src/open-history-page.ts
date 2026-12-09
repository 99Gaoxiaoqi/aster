import { focusTabButton, openPage } from './page-tabs'

/**
 * Bring the history page up: the tab that already shows it, or a new one.
 *
 * A thin wrapper on purpose - the "is it already open" decision lives in `openPage`, shared with the
 * skills page, so the two cannot drift apart again. They had: the sidebar footer's history button reused
 * the tab that was already there while the `history:open` action built a new one per press, so the same
 * command made one history page or five depending on which door it came through.
 *
 * `focusTabButton` rather than the skills page's focus helper: the skills page can land focus on its own
 * element when the tab never arrives, and a document in a native view has no such element here.
 */
export const openHistoryPage = (): void => {
  openPage('history', focusTabButton)
}

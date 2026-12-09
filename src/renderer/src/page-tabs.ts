import { PAGE_URLS, pageKeyOf, type PageKey } from '../../shared/page-key'
import { useShell } from './store'

/**
 * Bring one page up: the tab that already shows it, or a new one.
 *
 * One page, one tab. Two of them would be two live copies of the same surface, each with its own scroll
 * position, filter and half-written state, and the second one is never what somebody meant. The rule is
 * written once here and shared by every door: the sidebar toolbar's fixed buttons, the command palette,
 * the File menu and the Settings pane all end up in `openPage`.
 *
 * `focus` is passed in rather than imported so each page keeps its own answer to "where does focus go
 * when the dialog that asked for this page is gone" - the skills page has an element to land on, the
 * history page is a document in a native view and does not.
 */
export type FocusTab = (id: number) => void

/**
 * Hand focus to the tab button, and give up quietly.
 *
 * The tab strip renders from the store, so a tab created a moment ago is not in the DOM yet: this waits on
 * a condition ("that id is in `tabs`"), not on a frame count guessed to be enough. There is no timer and no
 * fallback element on purpose: a fallback would be a second answer to "where does focus go", and for a page
 * that is a real document there is nothing in this renderer to focus anyway.
 */
export const focusTabButton: FocusTab = (id) => {
  const move = (): boolean => {
    const button = document.querySelector<HTMLElement>(`.tab[data-tab-id="${id}"]`)
    if (button === null) return false
    button.focus()
    return true
  }
  if (move()) return
  const stop = useShell.subscribe((state) => {
    if (!state.tabs.some((tab) => tab.id === id)) return
    if (move()) stop()
  })
}

export const openPage = (page: PageKey, focus: FocusTab): void => {
  const state = useShell.getState()
  // `find` takes the first tab in strip order, which is creation order. Two consequences worth stating
  // rather than discovering later:
  //
  // - A tab that belongs to an agent is reused like any other. `activate` only brings a view forward;
  //   taking a page over is a separate, explicit action (`browser-manager.ts` `takeOverTab`). The footer's
  //   history button used to guard with `!tab.agent` and the skills button never did - merging the two
  //   doors dropped the guard as a decision, not by omission. If `activate` ever grows a side effect,
  //   this is the line to re-judge.
  // - A history tab opened with `?q=react` is not preferred merely because it was used last: "history"
  //   may bring the plain tab forward instead. Accepted, not sorted - "the tab you searched last wins" is
  //   a behaviour nobody asked for, and ranking tabs would add a second rule to a function whose whole job
  //   is "one page, one tab".
  const existing = state.tabs.find((tab) => pageKeyOf(tab) === page)
  if (existing !== undefined) {
    void window.aster.tabs.activate(existing.id)
    focus(existing.id)
    return
  }
  void window.aster.tabs
    .create({ url: PAGE_URLS[page], active: true })
    .then((tab) => focus(tab.id))
    .catch(() => undefined)
}

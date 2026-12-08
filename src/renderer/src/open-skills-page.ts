import { shellPageUrl } from '../../shared/pages'
import { useShell } from './store'

/**
 * Bring the skills page up: the tab that already shows it, or a new one.
 *
 * One page, one tab. Two of them would be two live copies of the same folder, each with its own reload
 * button and its own half-written editor draft, and the second one is never what somebody meant. The same
 * rule the history button follows (`chrome.tsx`), written once here because three surfaces now open it:
 * the command palette, the settings pane's "open the skills page" button, and the tab itself.
 */
/**
 * Hand focus to the tab the page is in.
 *
 * The surface that asked for this page is usually a dialog that is still fading out, and when it
 * unmounts whatever held focus inside it goes to the body - after which the click looks like it did
 * nothing, which is the exact complaint this button was opened to answer.
 *
 * The tab strip renders from the store, so a tab created a moment ago is not in the DOM yet: waiting on
 * the strip is a condition ("that id is in `tabs`"), not a number of frames guessed to be enough. If it
 * still never arrives, focus goes to the page the shell just drew rather than nowhere - landing on the
 * body is the one outcome this exists to prevent.
 */
const focusTab = (id: number): void => {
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
  window.setTimeout(() => {
    stop()
    document.querySelector<HTMLElement>('.skills-page')?.focus()
  }, 2_000)
}

export const openSkillsPage = (): void => {
  const state = useShell.getState()
  const existing = state.tabs.find((tab) => tab.shellPage === 'skills')
  if (existing !== undefined) {
    void window.aster.tabs.activate(existing.id)
    focusTab(existing.id)
    return
  }
  void window.aster.tabs
    .create({ url: shellPageUrl('skills'), active: true })
    .then((tab) => focusTab(tab.id))
    .catch(() => undefined)
}

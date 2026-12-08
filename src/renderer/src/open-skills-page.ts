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
export const openSkillsPage = (): void => {
  const state = useShell.getState()
  const existing = state.tabs.find((tab) => tab.shellPage === 'skills')
  if (existing !== undefined) {
    void window.aster.tabs.activate(existing.id)
    return
  }
  void window.aster.tabs.create({ url: shellPageUrl('skills'), active: true })
}

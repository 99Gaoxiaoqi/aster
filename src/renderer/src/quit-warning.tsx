import type { ReactElement } from 'react'

import { useShell } from './store'
import { useTranslate } from './use-i18n'

/**
 * The "hold to quit" prompt, while the quit key is down.
 *
 * It sits at the sidebar's foot because that is DOM the shell actually owns: the page is a native view
 * over the rest of the window, so a prompt centred there would be painted underneath it. It does not
 * take the pointer or the keyboard - the decision belongs to the key that summoned it.
 */
export function QuitWarning(): ReactElement | null {
  const t = useTranslate()
  const warning = useShell((state) => state.quitWarning)
  if (!warning) return null
  return (
    <div aria-live="assertive" className="quit-warning" role="status">
      <span className="quit-warning-fill" />
      <span className="quit-warning-text">{t('quit.hold')}</span>
    </div>
  )
}

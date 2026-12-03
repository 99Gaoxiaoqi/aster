import { useEffect } from 'react'
import type { ReactElement } from 'react'

import { useShell } from './store'
import { TOAST_MS } from './toast-model'
import { useTranslate } from './use-i18n'

/**
 * The one transient notice. Mounted once, in `App`.
 *
 * The timer belongs here rather than in the store: a store value that expires itself would need a
 * timer outside React and would keep running after the window unmounts. Keying the effect on `id` is
 * what makes a second message restart the clock instead of inheriting the first one's deadline.
 */
export function Toast(): ReactElement | null {
  const t = useTranslate()
  const toast = useShell((state) => state.toast)
  const dismiss = useShell((state) => state.dismissToast)

  useEffect(() => {
    if (toast === null) return
    const timer = window.setTimeout(() => dismiss(toast.id), TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [toast?.id])

  if (toast === null) return null

  const runAction = (): void => {
    const action = toast.action
    dismiss(toast.id)
    if (action !== undefined) void action.run()
  }

  return (
    <div className="toast" role="status">
      <span className="toast-text">{toast.text}</span>
      {toast.action === undefined ? null : (
        <button className="toast-action" onClick={runAction} type="button">
          {toast.action.label}
        </button>
      )}
      <button
        aria-label={t('toast.dismiss')}
        className="toast-close"
        onClick={() => dismiss(toast.id)}
        type="button"
      >
        ×
      </button>
    </div>
  )
}

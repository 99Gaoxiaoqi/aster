import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useShell } from './store'
import { TOAST_EXIT_FALLBACK_MS, TOAST_MS, isToastLeaving, shouldDismissToast } from './toast-model'
import { useTranslate } from './use-i18n'

/**
 * The one transient notice. Mounted once, in `App`.
 *
 * The timer belongs here rather than in the store: a store value that expires itself would need a
 * timer outside React and would keep running after the window unmounts. Keying the effect on `id` is
 * what makes a second message restart the clock instead of inheriting the first one's deadline.
 *
 * Leaving is a state of this component, not of the store. The store's `toast` is what is being said;
 * this file keeps saying it for one more animation (120ms) so the notice can leave instead of
 * disappearing. Removal waits for `animationend` rather than a second timer, which means the
 * reduced-motion override (1ms, still an animation) takes the same path.
 */
export function Toast(): ReactElement | null {
  const t = useTranslate()
  const toast = useShell((state) => state.toast)
  const dismiss = useShell((state) => state.dismissToast)
  const [leavingId, setLeavingId] = useState<number | null>(null)

  // A replacement message must not inherit the old row's exit: the id is the identity of what is said.
  useEffect(() => {
    if (toast === null || toast.id !== leavingId) setLeavingId(null)
  }, [toast?.id])

  useEffect(() => {
    if (toast === null) return
    const timer = window.setTimeout(() => setLeavingId(toast.id), TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [toast?.id])

  const leaving = toast !== null && isToastLeaving(leavingId, toast.id)

  // The exit normally ends on `transitionend`; this is the backstop for a leave requested before the
  // entrance ever produced a value to interpolate from.
  useEffect(() => {
    if (!leaving || toast === null) return
    const timer = window.setTimeout(() => dismiss(toast.id), TOAST_EXIT_FALLBACK_MS)
    return () => window.clearTimeout(timer)
  }, [leaving, toast?.id])

  if (toast === null) return null

  const runAction = (): void => {
    const action = toast.action
    setLeavingId(toast.id)
    if (action !== undefined) void action.run()
  }

  return (
    <div
      className={`toast${leaving ? ' leaving' : ''}`}
      role="status"
      onTransitionEnd={(event) => {
        // Only the exit ends the slot. The entrance also fires transitionend, and acting on that
        // would dismiss a toast the moment it appeared.
        if (shouldDismissToast(leaving, event.propertyName)) dismiss(toast.id)
      }}
    >
      <span className="toast-text">{toast.text}</span>
      {toast.action === undefined ? null : (
        <button className="toast-action" onClick={runAction} type="button">
          {toast.action.label}
        </button>
      )}
      <button
        aria-label={t('toast.dismiss')}
        className="toast-close"
        onClick={() => setLeavingId(toast.id)}
        type="button"
      >
        ×
      </button>
    </div>
  )
}

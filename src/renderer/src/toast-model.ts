/**
 * One transient message with an optional action, shown at the bottom of the sidebar.
 *
 * Why one slot rather than a queue: two toasts at once means the person has to choose which one to
 * read before it disappears, and the second one usually arrives while the first is being read. A new
 * message replaces the old one at the same place, which is also what "同一位置复用" means in the UX
 * brief.
 *
 * Why the sidebar and not the centre of the window: the page is a native `WebContentsView` drawn
 * above the DOM, so anything at the bottom centre of the window is painted *under* the page and is
 * invisible - the failure this repository has recorded more than once. The sidebar's foot is the
 * lowest strip of the window that is still DOM.
 */
export interface ToastAction {
  readonly label: string
  readonly run: () => void | Promise<void>
}

export interface Toast {
  readonly id: number
  readonly text: string
  readonly action?: ToastAction
}

/** How long a toast stays before it dismisses itself. */
export const TOAST_MS = 5000

/** The exit animation's name; the component removes the row when this one ends. */
export const TOAST_EXIT_ANIMATION = 'motion-toast-out'

/**
 * Whether this `animationend` is the one that ends the slot.
 *
 * The entrance animation fires the same event, so the name is checked, not just `leaving`. Kept as a
 * pure function because a second toast replacing the first is exactly the case a browser test would
 * need a window for: the new id is not the leaving id, so the old exit can never dismiss the new
 * message.
 */
export const shouldDismissToast = (leaving: boolean, animationName: string): boolean =>
  leaving && animationName === TOAST_EXIT_ANIMATION

/** The exit belongs to one toast id. A replacement is a different message, even in the same slot. */
export const isToastLeaving = (leavingId: number | null, toastId: number): boolean =>
  leavingId !== null && leavingId === toastId

/**
 * The next toast in the one slot. A pure function so the replacement rule can be tested without a
 * browser: the id has to move even when the text repeats, or the mounting component would keep its
 * old timer and the second identical message would vanish early.
 */
export const toastAfter = (current: Toast | null, text: string, action?: ToastAction): Toast => ({
  id: (current?.id ?? 0) + 1,
  text,
  ...(action === undefined ? {} : { action })
})

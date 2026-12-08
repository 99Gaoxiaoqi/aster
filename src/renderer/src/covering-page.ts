import { useEffect } from 'react'

import { useShell } from './store'

/**
 * Say that a box which is not a store flag is covering the page.
 *
 * The palette and the dialogs are found through `MODAL_FLAGS`, which is built from store fields; a
 * dropdown that lives in `chrome.tsx`'s local state has no field to name, and for a release that is
 * exactly why the address bar's suggestion list was painted under the page view. The count lives in
 * the store so `App` can hide the view without knowing which surface asked.
 *
 * Balanced by effect: opening twice is two counts, and the mirror cleanup closes exactly what this call
 * opened, in whatever order the surfaces happen to unmount.
 */
export const useCoversPage = (open: boolean): void => {
  useEffect(() => {
    if (!open) return
    const cover = useShell.getState().coverPage
    cover(true)
    return () => cover(false)
  }, [open])
}

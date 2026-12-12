/**
 * `aster://selection-card` - the card overlay's own document.
 *
 * The page is served by the overlay object itself (`SelectionCards.page`), because the card is state
 * that lives outside this process's route table; a 404 is the honest answer when the overlay is gone.
 */

import type { AsterPageDeps } from '../types'

export function selectionCardPage(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  return deps.selectionCards()?.page(url) ?? new Response(null, { status: 404 })
}

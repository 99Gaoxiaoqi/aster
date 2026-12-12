/**
 * `aster://quick-look/*` - the controls inside the hover card.
 *
 * The controls are two links to this address, and the action runs *after* the answer is written: the
 * card is destroyed by the action, and a response written after its view is gone has nowhere to go.
 */

import { renderQuickLookControls } from '../../quick-look-controls'
import type { AsterPageDeps } from '../types'

export function quickLookPage(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  // The card's controls are two links to this address. A link is answered where the state lives -
  // the same shape the history page uses for its delete rows - so the controls page needs no
  // bridge at all. The action runs after the answer, because closing the card destroys the very
  // view that is waiting for this response.
  const action = url.pathname.replace(/^\//, '')
  if (action === 'close' || action === 'promote') {
    setTimeout(() => {
      for (const entry of deps.windows().all()) entry.value.browser.quickLookAction(action)
    }, 0)
  }
  return new Response(renderQuickLookControls(deps.pageLanguage()), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  })
}

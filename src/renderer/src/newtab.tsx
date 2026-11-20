/**
 * The new-tab entry: the only file that knows this document is a page and not the shell.
 *
 * Two things happen here and nowhere else.
 *
 * 1. The data comes out of the JSON script element and becomes `window.__NEWTAB__`, which is the shape
 *    `NewtabPage` reads. Reading it here keeps the component free of document plumbing, and a page whose blob
 *    is missing or malformed still mounts: it just draws the fresh-profile page instead of a stack trace.
 * 2. The shell's stylesheet is imported, not a copy of it. Tokens are the thing four gates check for parity,
 *    and a second copy in a page stylesheet is a second thing to keep in step - the exact failure the tokens
 *    document warns about.
 */
import { createRoot } from 'react-dom/client'

import { NewtabPage } from './newtab-page'
import './styles.css'

declare global {
  interface Window {
    __NEWTAB__?: unknown
  }
}

const readBlob = (): unknown => {
  const element = document.getElementById('newtab-data')
  const text = element?.textContent ?? ''
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    // A blob we cannot parse is the same as no blob: the page still has to draw.
    return undefined
  }
}

window.__NEWTAB__ = readBlob()

const root = document.getElementById('root')
if (root !== null) createRoot(root).render(<NewtabPage />)

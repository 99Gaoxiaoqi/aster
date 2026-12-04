// The page-side half of "open links in a Quick Look card".
//
// Main decides whether the feature is on and tells each page; this slice only reports a click that
// main would want, with the link's box so the card can grow out of it. The alternative - intercepting
// every navigation in main - cannot tell a link click from a form submit or a script's `location.href`,
// and opening those in a card would be a behaviour nobody asked for.
//
// Rules this file keeps:
//
//   * nothing is exposed on `window`: the page cannot call it, read it, or switch it on;
//   * when the feature is off (the default), a click costs one boolean test and nothing is sent;
//   * modifier clicks and already-handled clicks are left completely alone - Ctrl still opens a tab,
//     Shift still opens a window, and a page that called `preventDefault` still wins.
//
// The box is in CSS pixels, relative to the viewport. Main converts it into window coordinates using
// the tab view's bounds and zoom; a link inside a scrolled page needs no scroll offset because
// `getBoundingClientRect` is already what the person sees.

import { LINK_CLICK_CHANNEL, LINK_MODE_CHANNEL, type LinkClickReport } from '../shared/quick-look'

/** The two things this slice needs from Electron, named so a test can supply fakes. */
export interface LinkIpc {
  send: (channel: string, payload: unknown) => void
  on: (channel: string, listener: (event: unknown, payload: unknown) => void) => void
}

/** The parts of an `Element` this slice reads. */
export interface ElementLike {
  closest: (selector: string) => ElementLike | null
  readonly href?: string
  hasAttribute: (name: string) => boolean
  getAttribute: (name: string) => string | null
  getBoundingClientRect: () => { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}

/** The parts of a click event this slice reads. */
export interface ClickEventLike {
  readonly defaultPrevented: boolean
  readonly button: number
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly target: unknown
  preventDefault: () => void
}

export interface LinkDocument {
  addEventListener: (type: 'click', listener: (event: ClickEventLike) => void, capture: boolean) => void
}

export interface LinkLocation {
  readonly protocol: string
}

export interface LinkRelayEnv {
  readonly ipc: LinkIpc
  readonly document: LinkDocument
  readonly location: LinkLocation
}

export const installLinkRelay = (env: LinkRelayEnv): void => {
  // Internal pages and files have no site to look at, and their links are the app's own controls.
  if (env.location.protocol !== 'http:' && env.location.protocol !== 'https:') return

  let enabled = false
  env.ipc.on(LINK_MODE_CHANNEL, (_event, payload) => {
    enabled = payload === true
  })

  env.document.addEventListener(
    'click',
    (event) => {
      if (!enabled || event.defaultPrevented) return
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      const target = event.target as ElementLike | null
      const anchor = target === null ? null : target.closest('a[href]')
      if (anchor === null) return
      // A download is a file, not a page; an in-page anchor is the same document. Neither is something
      // a card can show, and swallowing the click would make the browser look broken.
      if (anchor.hasAttribute('download')) return
      if ((anchor.getAttribute('href') ?? '').startsWith('#')) return
      const url = anchor.href ?? ''
      if (!/^https?:\/\//i.test(url)) return
      const box = anchor.getBoundingClientRect()
      if (!Number.isFinite(box.x) || !Number.isFinite(box.y) || box.width <= 0 || box.height <= 0) return
      const report: LinkClickReport = { url, rect: { x: box.x, y: box.y, width: box.width, height: box.height } }
      event.preventDefault()
      env.ipc.send(LINK_CLICK_CHANNEL, report)
    },
    true
  )
}

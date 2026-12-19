/**
 * Row-level settings anchors (#259): a small table of stable ids other surfaces can open Settings
 * with, plus the DOM reveal that scrolls, highlights and focuses the matching row.
 *
 * The table is the authority for which pane an anchor lives in. `resolveAnchor` never guesses:
 * an id outside the table returns null so callers fall back to the pane top.
 */
export type SectionId =
  | 'general'
  | 'browsing'
  | 'agent'
  | 'profiles'
  | 'privacy'
  | 'signins'
  | 'extensions'
  | 'schedule'
  | 'keys'

export type SettingsAnchorId = 'agent.apiKey' | 'agent.baseUrl' | 'agent.engine' | 'browsing.proxy'

export const ANCHORS: Record<SettingsAnchorId, { readonly pane: SectionId }> = {
  'agent.apiKey': { pane: 'agent' },
  'agent.baseUrl': { pane: 'agent' },
  'agent.engine': { pane: 'agent' },
  'browsing.proxy': { pane: 'browsing' }
}

/** Resolve a pending anchor id; unknown ids return null instead of falling through to a wrong row. */
export const resolveAnchor = (id: string | null | undefined): { readonly pane: SectionId } | null => {
  if (id === null || id === undefined) return null
  return Object.prototype.hasOwnProperty.call(ANCHORS, id) ? ANCHORS[id as SettingsAnchorId] : null
}

const FOCUSABLE_CONTROL =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * A focused anchor row is a reading stop, not a tab stop. The dialog's focus trap bypasses the browser's
 * own Tab order, so it asks this helper for the row's first control before falling back to the dialog ring.
 */
export const focusRowControl = (active: Element | null, backwards: boolean): boolean => {
  if (backwards || active === null) return false
  const row = active as HTMLElement
  if (row.dataset?.settingsAnchor === undefined) return false
  for (const control of Array.from(row.querySelectorAll<HTMLElement>(FOCUSABLE_CONTROL))) {
    if (control.tabIndex >= 0 && !control.hidden) {
      control.focus()
      return true
    }
  }
  return false
}

/**
 * Reveal the row carrying `data-settings-anchor="<id>"` inside the mounted pane. Returns a cleanup
 * that cancels a pending retry; once the row has been found, the wash and its timer own themselves
 * so clearing the pending anchor does not cut the 1800ms highlight short.
 */
export const revealSettingsAnchor = (
  open: boolean,
  root: HTMLElement | null,
  pane: string | null,
  anchor: string | null,
  setPane: (pane: string) => void,
  clearAnchor: () => void,
  highlightClass: string,
  highlightMs: number
): (() => void) | void => {
  if (!open || anchor === null) return
  const resolved = resolveAnchor(anchor)
  if (root === null) return
  if (resolved === null) {
    root.scrollTop = 0
    clearAnchor()
    return
  }
  if (pane !== resolved.pane) {
    root.scrollTop = 0
    setPane(resolved.pane)
    return
  }

  let cancelled = false
  let retry = 0
  const started = performance.now()
  const find = (): HTMLElement | null => {
    const rows = root.querySelectorAll<HTMLElement>('[data-settings-anchor]')
    for (const row of rows) {
      if (row.dataset.settingsAnchor === anchor) return row
    }
    return null
  }
  const run = (): void => {
    if (cancelled) return
    const target = find()
    if (target === null) {
      if (performance.now() - started < 1600) {
        retry = window.setTimeout(run, 80)
        return
      }
      root.scrollTop = 0
      clearAnchor()
      return
    }
    root.querySelectorAll<HTMLElement>(`.${highlightClass}`).forEach((row) => row.classList.remove(highlightClass))
    target.classList.add(highlightClass)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const behavior: ScrollBehavior = reduced ? 'auto' : 'smooth'
    const place = (instant = false): void => {
      if (!target.isConnected) return
      const box = root.getBoundingClientRect()
      const rect = target.getBoundingClientRect()
      if (rect.top >= box.top && rect.bottom <= box.bottom) return
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: instant ? 'auto' : behavior })
    }
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior })
    target.tabIndex = -1
    target.focus({ preventScroll: true })
    const settle = [160, 400, 800, 1200].map((ms) => window.setTimeout(() => place(), ms))
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => place(true))
      observer.observe(target)
      const card = target.closest<HTMLElement>('.settings-pane') ?? root
      if (card !== target) observer.observe(card)
    }
    window.setTimeout(() => {
      for (const timer of settle) window.clearTimeout(timer)
      observer?.disconnect()
      observer = null
      target.classList.remove(highlightClass)
    }, highlightMs)
    clearAnchor()
  }
  run()
  return () => {
    cancelled = true
    window.clearTimeout(retry)
  }
}

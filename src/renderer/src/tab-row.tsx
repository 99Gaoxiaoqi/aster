const CloseIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
)

import type { TabInfo } from '../../shared/types'
import type { TabAccess } from './store'
import type { TabPresence } from './store'
import { useRef } from 'react'
import { tabLabel } from './tab-label'
import { useTranslate } from './use-i18n'
function TabRow({ tab, active, selected, access, presence, onActivate, onClose, onToggleOwnership, onMenu, onPeek, onDragStart, onDragOver, onDrop, onDragEnd, dragging, dropTarget }: {
  tab: TabInfo
  active: boolean
  /** Picked with Ctrl/Shift for a multi-tab close. */
  selected: boolean
  /** null for a tab the agent never opened: those get no badge and no button, so
   *  ordinary user tabs stay visually unchanged. */
  access: TabAccess | null
  /** What the agent is doing with this tab right now, or undefined when main has said nothing about it. */
  presence: TabPresence | undefined
  onActivate: (event: React.MouseEvent) => void
  onClose: () => void
  onToggleOwnership: () => void
  /** Right-click opens the shared tab menu; the row only reports where and which tab. */
  onMenu: (event: React.MouseEvent, tab: TabInfo) => void
  /** Reports where the row is, so the preview can sit next to it. Null when the mouse leaves. */
  onPeek: (target: { id: number; title: string; url: string; rect: { top: number; height: number } } | null) => void
  /** Drag wiring. Absent on agent rows, which are not draggable. */
  onDragStart?: () => void
  onDragOver?: (event: React.DragEvent) => void
  onDrop?: (event: React.DragEvent) => void
  onDragEnd?: () => void
  dragging?: boolean
  dropTarget?: boolean
}) {
  const t = useTranslate()
  const peekTimer = useRef<number | null>(null)
  const presenceText = (state: string): string => {
    switch (state) {
      case 'running':
        return t('presence.running')
      case 'awaiting-input':
        return t('presence.awaiting-input')
      case 'error':
        return t('presence.error')
      case 'taken-over':
        return t('presence.taken-over')
      case 'done':
        // The one state that asks the person for a glance. Its own words, not "Ready": a finished result
        // nobody has looked at is not the same page as one that never ran.
        return t('presence.done')
      case 'stopped':
        // A round the person ended. Saying "Ready" here would erase their own action from the strip, and
        // saying "Stopped with an error" would blame the wrong thing.
        return t('presence.stopped')
      default:
        return ''
    }
  }
  return (
    // `data-tab-id` is the handle a surface that opened a tab uses to leave focus on the strip.
    <button
      className={`tab${active ? ' active' : ''}${selected ? ' selected' : ''}${tab.agent ? ' agent' : ''}${dragging ? ' dragging' : ''}${dropTarget ? ' drop-target' : ''}`}
      data-tab-id={tab.id}
      onClick={onActivate}
      draggable={!tab.agent && onDragStart !== undefined}
      onDragStart={(event) => {
        if (tab.agent || onDragStart === undefined) return
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', String(tab.id))
        onDragStart()
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      onAuxClick={(event) => {
        if (event.button === 1) onClose()
      }}
      onContextMenu={(event) => onMenu(event, tab)}
      // Hover, not focus: a preview on keyboard focus would cover the list the keyboard is moving
      // through. `onPeek(null)` on leave, so a card cannot outlive the mouse.
      onMouseEnter={(event) => {
        // 400ms, not on arrival: a pointer crossing the strip on its way somewhere else must not capture a page.
        // The timer is cleared on leave, so only a rest produces a card.
        const row = event.currentTarget
        peekTimer.current = window.setTimeout(() => {
            // The card lives in the sidebar column, aligned to this tab's top. It used to be placed
          // relative to the tab's left edge (`right: viewport - left`), which put a 320px card at
          // x=-312 - entirely outside the window - because the tabs are inside the 248px sidebar.
          const rect = row.getBoundingClientRect()
          onPeek({
            id: tab.id,
            title: tabLabel(tab, t),
            url: tab.displayUrl,
            rect: { top: rect.top, height: rect.height }
          })
        }, 400)
      }}
      onMouseLeave={() => {
        if (peekTimer.current !== null) {
          window.clearTimeout(peekTimer.current)
          peekTimer.current = null
        }
        onPeek(null)
      }}
      title={`${tabLabel(tab, t)}\n${tab.displayUrl}`}
      type="button"
    >
      <span className="tab-icon">
        <span className="tab-dot" style={{ backgroundColor: tab.color }} />
        {tab.favicon === undefined ? null : (
          <img
            alt=""
            className="tab-favicon"
            key={tab.favicon}
            src={tab.favicon}
            // A file evicted since the list was drawn answers 404; the owner dot underneath is the
            // honest fallback, and a broken-image glyph is not.
            onError={(event) => {
              event.currentTarget.style.display = 'none'
            }}
          />
        )}
      </span>
      <span className="tab-title">
        {tab.loading ? tab.title || t('chrome.loading') : tabLabel(tab, t)}
        {presence === undefined || presence.state === 'idle' ? null : (
          <span className={`tab-presence ${presence.state}`}>
            {presenceText(presence.state)}
          </span>
        )}
      </span>
      {tab.private === true ? (
        <span aria-label={t('chrome.privateTabLabel')} className="tab-private" title={t('chrome.privateTabHint')}>
          {'\u{1F576}'}
        </span>
      ) : null}
      {tab.muted === true ? (
        <span aria-label={t('chrome.mutedLabel')} className="tab-muted" title={t('chrome.mutedHint')}>
          {'\u{1F507}'}
        </span>
      ) : null}
      {access ? (
        <>
          <span className={`tab-owner ${access.ownership}`} title={access.ownership === 'user' ? t('chrome.ownerMineHint') : t('chrome.ownerAgentHint')}>
            {access.ownership === 'user' ? t('chrome.ownerMine') : t('chrome.ownerAgent')}
          </span>
          <span
            className="tab-access"
            onClick={(event) => {
              event.stopPropagation()
              onToggleOwnership()
            }}
            role="button"
            tabIndex={-1}
            title={access.ownership === 'user' ? t('chrome.handBackHint') : t('chrome.takeOverHint')}
          >
            {access.busy ? '\u2026' : access.ownership === 'user' ? t('chrome.handBack') : t('chrome.takeOver')}
          </span>
        </>
      ) : null}
      <span
        className="tab-close"
        aria-label={t('chrome.closeTab')}
        onClick={(event) => {
          event.stopPropagation()
          onClose()
        }}
        role="button"
        tabIndex={-1}
      >
        <CloseIcon />
      </span>
      {access?.error ? (
        <span className="tab-error" title={access.error}>
          {access.error}
        </span>
      ) : null}
    </button>
  )
}

/**
 * One pinned tab, drawn as a small block instead of a row.
 *
 * A tile is a live tab, not a saved url (that is `Pins`, under the address bar). Clicking activates the
 * tab; the initial is the only identity small enough to fit, and the tooltip carries the full title so a
 * guess is never the last word. The colour dot is the tab's own owner colour.
 */
export { TabRow }

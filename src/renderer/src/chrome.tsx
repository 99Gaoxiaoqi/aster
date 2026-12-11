import { useCallback, useEffect, useRef, useState } from 'react'
import { resolveOwnership, useShell, type TabAccess, type TabPresence } from './store'
import { useAction } from './command-palette'
import { actionById, actionLabel } from '../../shared/actions'
import { ContextMenu, runGroupItem, runTabItem, tabMenuContext, useGroupContextMenu, useTabContextMenu } from './context-menu'
import { readableError } from './surface-error'
import { Pin as PinIcon, Settings2, Sparkles, Star, Wand2 } from 'lucide-react'
import { undoOrReport } from './undo'
import { Peek, type PeekTarget } from './peek'
import { OrganizeTabs } from './organize-tabs'
import { buildRows, enterTarget, nextIndex, shouldShowList, type HistoryLike, type SuggestionRow } from './address-suggest'
import { worthSuggesting } from '../../shared/search-suggest'
import { offerForSite } from '../../shared/skill-suggestions'
import { NO_SCHEDULE, pickToSchedule, type SchedulePick } from '../../shared/skill-schedule'
import { runSavedSkill } from './skill-offer-flow'
import { SkillSchedulePicker } from './skill-schedule-picker'
import { Pins } from './pins'
import { SidebarToolbar } from './sidebar-toolbar'
import { SpacesBar } from './spaces-bar'
import { SitePanel } from './site-panel'
import { MediaButton } from './media-button'
import type { PanelTrust } from './site-panel-model'
import {
  DEFAULT_GROUP_COLOR,
  GROUP_COLORS,
  groupColorCss,
  type GroupColorId
} from '../../shared/user-groups'
import type { DropTarget } from '../../shared/tab-drag'
import type { TabInfo, TabGroupInfo } from '../../shared/types'
import { pickTab } from './tab-selection'

// Chromium resolves 'aster://newtab' to 'aster://newtab/' on load, so any comparison against the
// slash-less spelling silently fails. Both spellings are new-tab pages; nothing else is.
const NEW_TAB_PATTERN = /^aster:\/\/newtab(?:\/|[?#]|$)/
const isNewTabUrl = (url: string | undefined): boolean => url !== undefined && NEW_TAB_PATTERN.test(url)
import { useMotionLive } from './motion-live'
import { useExitWhenClosed } from './use-exit-presence'
import { useCoversPage } from './covering-page'
import { useLanguage, useTranslate } from './use-i18n'
import { tabLabel } from './tab-label'
import { engineModelLine } from './engine-label'
import { modelInfoOf } from '../../shared/engines'

const PlusIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
)
const CloseIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
)

/** The synthetic row the test hook draws on. Negative so it can never collide with a real
 *  browser tab id, and so `tabAccess[-1]` is obviously not a tab the user owns. */
const DEBUG_TAB_ID = -1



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
function PinnedTile({ tab, active, selected, onActivate, onClose, onMenu, onDragStart, onDragOver, onDrop, onDragEnd, dragging, dropTarget }: {
  tab: TabInfo
  active: boolean
  selected: boolean
  onActivate: (event: React.MouseEvent) => void
  onClose: () => void
  onMenu: (event: React.MouseEvent, tab: TabInfo) => void
  onDragStart: () => void
  onDragOver: (event: React.DragEvent) => void
  onDrop: (event: React.DragEvent) => void
  onDragEnd: () => void
  dragging: boolean
  dropTarget: boolean
}) {
  const t = useTranslate()
  const label = tabLabel(tab, t) || t('chrome.tabFallback')
  const initial = Array.from(label.trim())[0] ?? '?'
  return (
    <button
      type="button"
      className={`pinned-tile${active ? ' active' : ''}${selected ? ' selected' : ''}${dragging ? ' dragging' : ''}${dropTarget ? ' drop-target' : ''}`}
      title={`${label}\n${tab.displayUrl}`}
      aria-label={label}
      draggable
      onClick={onActivate}
      onAuxClick={(event) => {
        if (event.button === 1) onClose()
      }}
      onContextMenu={(event) => onMenu(event, tab)}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', String(tab.id))
        onDragStart()
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <span className="pinned-icon">
        <span className="pinned-initial">{initial}</span>
        {tab.favicon === undefined ? null : (
          <img
            alt=""
            className="pinned-favicon"
            key={tab.favicon}
            src={tab.favicon}
            onError={(event) => {
              event.currentTarget.style.display = 'none'
            }}
          />
        )}
      </span>
      <span className="pinned-dot" style={{ backgroundColor: tab.color }} />
    </button>
  )
}

function GroupHeader({ group, count, onToggle, onMenu, onDragOver, onDrop, dropTarget }: {
  group: TabGroupInfo
  count: number
  onToggle: () => void
  onMenu: (event: React.MouseEvent) => void
  onDragOver: (event: React.DragEvent) => void
  onDrop: (event: React.DragEvent) => void
  dropTarget: boolean
}) {
  return (
    <div
      className={`group-head${dropTarget ? ' drop-target' : ''}`}
      onContextMenu={onMenu}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <button type="button" className="group-toggle" onClick={onToggle} aria-expanded={!group.collapsed}>
        <span className="group-dot" style={{ backgroundColor: groupColorCss(group.color) }} />
        <span className="group-name">{group.name}</span>
        <span className="group-count">{count}</span>
        <span className="group-chevron">{group.collapsed ? '\u25B8' : '\u25BE'}</span>
      </button>
    </div>
  )
}

/**
 * The three inline panels the group actions open: create/rename, pick a colour, pick a destination group.
 *
 * They live in the sidebar rather than as dialogs because the page is a native view drawn above the DOM:
 * a small overlay over the tab strip is visible, a modal over the page needs the whole page hidden. The
 * open state is in the store so the action dispatcher - which cannot see this component - can start one.
 */
function GroupPanels() {
  const t = useTranslate()
  const groups = useShell((state) => state.groups)
  const groupEdit = useShell((state) => state.groupEdit)
  const setGroupEdit = useShell((state) => state.setGroupEdit)
  const moveTabTarget = useShell((state) => state.moveTabTarget)
  const setMoveTabTarget = useShell((state) => state.setMoveTabTarget)
  const recolorGroupId = useShell((state) => state.recolorGroupId)
  const setRecolorGroupId = useShell((state) => state.setRecolorGroupId)
  const [name, setName] = useState('')
  const [color, setColor] = useState<GroupColorId>(DEFAULT_GROUP_COLOR)

  // Three inline panels, three flags. Each one closes by clearing its flag (submit, cancel, a pick),
  // and the hooks keep the panel mounted for the 80ms fade instead of folding it away mid-click.
  const editPanel = useExitWhenClosed<HTMLFormElement>(groupEdit !== null, () => setGroupEdit(null), 80)
  const colorPanel = useExitWhenClosed<HTMLDivElement>(recolorGroupId !== null, () => setRecolorGroupId(null), 80)
  const movePanel = useExitWhenClosed<HTMLDivElement>(moveTabTarget !== null, () => setMoveTabTarget(null), 80)
  // The store clears the panel's data the moment its close runs, but the leaving DOM still has one
  // fade to play; the last non-null value keeps that frame alive until `mounted` drops it.
  const lastGroupEdit = useRef(groupEdit)
  if (groupEdit !== null) lastGroupEdit.current = groupEdit
  const lastRecolorId = useRef(recolorGroupId)
  if (recolorGroupId !== null) lastRecolorId.current = recolorGroupId
  const lastMoveTarget = useRef(moveTabTarget)
  if (moveTabTarget !== null) lastMoveTarget.current = moveTabTarget
  // Inside a leaving panel these refs are the closed snapshot; the guards below read them instead of
  // the (already cleared) store value.
  const editData = (editPanel.leaving ? lastGroupEdit.current : groupEdit) ?? lastGroupEdit.current
  const recolorId = colorPanel.leaving ? lastRecolorId.current : recolorGroupId
  const moveTarget = movePanel.leaving ? lastMoveTarget.current : moveTabTarget

  // Seed the form when it opens, and again if the group's current name arrives from a push underneath it.
  useEffect(() => {
    if (groupEdit === null) return
    setName(groupEdit.kind === 'rename' ? groups.find((group) => group.id === groupEdit.groupId)?.name ?? '' : '')
    if (editData !== null && editData.kind === 'create') setColor(DEFAULT_GROUP_COLOR)
  }, [groupEdit, groups])

  const submit = (event: React.FormEvent): void => {
    event.preventDefault()
    const edit = groupEdit
    const clean = name.trim()
    if (edit === null || clean === '') return
    if (edit.kind === 'create') {
      void window.aster.groups.create(clean, color).then((group) => {
        // "New group and move this tab here" is one intent from the menu, so the move follows the
        // create rather than making the user open the picker again after naming the group.
        if (group !== null && edit.moveTabId !== undefined) {
          void window.aster.tabs.move(edit.moveTabId, { pinned: false, groupId: group.id, beforeId: null })
        }
        editPanel.requestExit()
      })
      return
    }
    void window.aster.groups.rename(edit.groupId, clean).then(() => editPanel.requestExit())
  }

  const moveTo = (groupId: string | null): void => {
    if (moveTabTarget === null) return
    void window.aster.tabs.move(moveTabTarget, { pinned: false, groupId, beforeId: null })
    movePanel.requestExit()
  }

  if (!editPanel.mounted && !movePanel.mounted && !colorPanel.mounted) return null

  return (
    <div className="group-panels">
      {editPanel.mounted && editData !== null ? (
        <form
          className={`group-editor${editPanel.leaving ? ' leaving' : ''}`} inert={editPanel.leaving || undefined}
          onAnimationEnd={editPanel.onAnimationEnd}
          onSubmit={submit}
        >
          <div className="group-editor-title">{editData.kind === 'create' ? t('chrome.groupCreateTitle') : t('chrome.groupRenameTitle')}</div>
          <input
            autoFocus
            className="group-editor-input"
            maxLength={40}
            placeholder={t('chrome.groupNamePlaceholder')}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          {editData.kind === 'create' ? (
            <div className="group-swatches" role="group" aria-label={t('chrome.groupColor')}>
              {GROUP_COLORS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`group-swatch${entry.id === color ? ' active' : ''}`}
                  style={{ backgroundColor: groupColorCss(entry.id) }}
                  aria-label={entry.label}
                  title={entry.label}
                  onClick={() => setColor(entry.id)}
                />
              ))}
            </div>
          ) : null}
          <div className="group-editor-actions">
            <button
              type="submit"
              className="group-editor-save"
              data-disabled-reason={name.trim() === '' ? t('chrome.groupNameRequired') : undefined}
              disabled={name.trim() === ''}
            >
              {t('chrome.save')}
            </button>
            <button type="button" className="group-editor-cancel" onClick={() => editPanel.requestExit()}>
              {t('chrome.cancel')}
            </button>
          </div>
        </form>
      ) : null}

      {colorPanel.mounted && recolorId !== null ? (
        <div
          className={`group-editor${colorPanel.leaving ? ' leaving' : ''}`} inert={colorPanel.leaving || undefined}
          onAnimationEnd={colorPanel.onAnimationEnd}
        >
          <div className="group-editor-title">{t('chrome.groupColor')}</div>
          <div className="group-swatches" role="group" aria-label={t('chrome.groupColor')}>
            {GROUP_COLORS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`group-swatch${groups.find((group) => group.id === recolorId)?.color === entry.id ? ' active' : ''}`}
                style={{ backgroundColor: groupColorCss(entry.id) }}
                aria-label={entry.label}
                title={entry.label}
                onClick={() => {
                  void window.aster.groups.setColor(recolorId, entry.id)
                  colorPanel.requestExit()
                }}
              />
            ))}
          </div>
          <div className="group-editor-actions">
            <button type="button" className="group-editor-cancel" onClick={() => colorPanel.requestExit()}>
              {t('chrome.cancel')}
            </button>
          </div>
        </div>
      ) : null}

      {movePanel.mounted && moveTarget !== null ? (
        <div
          aria-label={t('chrome.moveToGroup')}
          className={`group-editor${movePanel.leaving ? ' leaving' : ''}`} inert={movePanel.leaving || undefined}
          onAnimationEnd={movePanel.onAnimationEnd}
          role="menu"
        >
          <div className="group-editor-title">{t('chrome.moveToGroup')}</div>
          <button type="button" className="group-choice" onClick={() => moveTo(null)}>
            {t('chrome.ungrouped')}
          </button>
          {groups.map((group) => (
            <button key={group.id} type="button" className="group-choice" onClick={() => moveTo(group.id)}>
              <span className="group-dot" style={{ backgroundColor: groupColorCss(group.color) }} />
              {group.name}
            </button>
          ))}
          <button
            type="button"
            className="group-choice"
            onClick={() => {
              const tabId = moveTarget
              setMoveTabTarget(null)
              setGroupEdit({ kind: 'create', moveTabId: tabId })
            }}
          >
            {t('chrome.newGroupEllipsis')}
          </button>
          <button type="button" className="group-editor-cancel" onClick={() => movePanel.requestExit()}>
            {t('chrome.cancel')}
          </button>
        </div>
      ) : null}
    </div>
  )
}


export function Sidebar() {
  const t = useTranslate()
  const tabs = useShell((state) => state.tabs)
  const groups = useShell((state) => state.groups)
  const activeId = useShell((state) => state.activeId)
  // The footer names the runner the open conversation is on, not the configured provider model: the
  // two are different facts, and only the first one answers "what is running right now".
  const agent = useShell((state) => state.agent)
  // The footer is the only place that still names the runner once the agent panel is collapsed, so it
  // keeps the engine name even though the pill names it too. The line is longer than the button, and
  // the model name is what gets cut: `title` carries the whole line so the tail is still reachable.
  const footModelText = engineModelLine(
    agent.engineId,
    agent.engineName,
    modelInfoOf(agent.engines ?? [], { engineId: agent.engineId ?? '', model: agent.model }),
    agent.model,
    t('chrome.notConnected'),
    t
  )
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  const suggestionCount = useShell((state) => state.suggestions.pending)
  const tabAccess = useShell((state) => state.tabAccess)
  const presence = useShell((state) => state.presence)
  const setTabAccess = useShell((state) => state.setTabAccess)
  const selectedTabIds = useShell((state) => state.selectedTabIds)
  const selectionAnchor = useShell((state) => state.selectionAnchor)
  const setSelection = useShell((state) => state.setSelection)
  /** Set by the preload bridge only when the app started with `ASTER_TEST_HOOKS=1`. Without
   *  it the debug row below does not exist at all - not hidden by CSS, not rendered. */
  // One menu instance for the whole sidebar: two rows each rendering their own would let two
  // menus open at once. The runner is taken without subscribing - App owns the subscription.
  const tabMenu = useTabContextMenu()
  const groupMenu = useGroupContextMenu()
  const run = useAction()

  const testHooks = window.aster.testHooks === true

  const accessFor = (tab: TabInfo): TabAccess | null => {
    const known = tabAccess[tab.id]
    if (known) return known
    if (tab.agent) return { ownership: 'agent', busy: false, error: null }
    // A tab that is not the agent's may still be one the agent opened and the user took
    // over. `agentOwned` records where the tab came from (`agent` records who holds it
    // now), so the 我的 badge and the 交还 button survive a restart. No cast: the field is
    // declared on TabInfo, and a cast here would silently conflate "undefined" (main has
    // not started reporting it) with `false` (a tab the user opened).
    if (tab.agentOwned) return { ownership: 'user', busy: false, error: null }
    return null
  }

  /** One entry point for both directions. The button label is derived from current
   *  ownership, so "take over" and "hand back" can never disagree with what is shown.
   *  Success is applied locally straight away (no refetch), failure is kept on the row. */
  /** The one place a take-over result is applied. The real button and the test-only
   *  trigger both call this, so a failure lands in the same `tabAccess.error` field and
   *  is drawn by the same `TabRow`. A separate error path here would only prove that the
   *  test renders its own message. */
  const runOwnershipAction = async (
    id: number,
    call: () => Promise<unknown>,
    expected: 'user' | 'agent'
  ) => {
    setTabAccess(id, { busy: true, error: null })
    try {
      const result = await call()
      const declared = (result as { ownership?: 'user' | 'agent' } | null)?.ownership
      setTabAccess(id, { ownership: declared ?? expected, busy: false, error: null })
    } catch (error) {
      setTabAccess(id, { busy: false, error: readableError(error) })
    }
  }

  const toggleOwnership = async (tab: TabInfo) => {
    const current = resolveOwnership(tab, tabAccess[tab.id])
    const action = current === 'user' ? 'handBack' : 'takeOver'
    const expected = current === 'user' ? 'agent' : 'user'
    await runOwnershipAction(tab.id, () => window.aster.tabs[action](tab.id), expected)
  }

  /** Test-only. Rendered only when the app was started with `ASTER_TEST_HOOKS=1`, and it is
   *  a real `TabRow` fed a synthetic tab at id -1, so its failure is drawn by the row
   *  component rather than by a bespoke error label. */
  const debugTakeOver = window.aster.debugTakeOver
  const triggerDebugFailure = () => {
    if (!debugTakeOver) {
      setTabAccess(DEBUG_TAB_ID, {
        busy: false,
        error: 'debugTakeOver is not registered on the main side'
      })
      return
    }
    void runOwnershipAction(DEBUG_TAB_ID, () => debugTakeOver(DEBUG_TAB_ID), 'user')
  }

  const userTabs = tabs.filter((tab) => !tab.agent)
  const pinnedTabs = userTabs.filter((tab) => tab.pinned === true)
  const unpinned = userTabs.filter((tab) => tab.pinned !== true)
  // A `groupId` naming a group that is not in the list (an old file, a failed push) is drawn as
  // ungrouped. The parser clears that on restore; this is the same rule for a live push.
  const knownGroups = new Set(groups.map((group) => group.id))
  const ungrouped = unpinned.filter((tab) => tab.groupId === undefined || tab.groupId === '' || !knownGroups.has(tab.groupId))
  const sections = groups.map((group) => ({
    group,
    tabs: unpinned.filter((tab) => tab.groupId === group.id)
  }))
  const agentGroups = [...new Set(tabs.filter((tab) => tab.agent).map((tab) => tab.group))]
  /** What "range" means for Shift: the rows the sidebar draws, in reading order. Agent rows are not
   *  closable by Ctrl+W, so they are not part of a multi-tab close and are not counted here. */
  const visibleOrder = [...pinnedTabs, ...ungrouped, ...sections.flatMap((section) => section.tabs)].map((tab) => tab.id)
  const activate = (id: number) => void window.aster.tabs.activate(id)
  const pick = (id: number, event: React.MouseEvent): void => {
    const mode = event.metaKey || event.ctrlKey ? 'toggle' : event.shiftKey ? 'range' : 'replace'
    if (mode === 'replace') {
      // Clearing before activating: the pick is an explicit "just this one", and a stale selection
      // would make the next Ctrl+W close tabs nobody meant to pick.
      if (selectedTabIds.length > 0) setSelection([], null)
      activate(id)
      return
    }
    const next = pickTab({ ids: selectedTabIds, anchor: selectionAnchor }, id, visibleOrder, mode)
    setSelection([...next.ids], next.anchor)
  }
  const close = (id: number) => {
    // Remembered before the close lands: afterwards main no longer knows the tab existed, and
    // tabs:reopen would have nothing to restore.
    const tab = tabs.find((item) => item.id === id)
    if (tab) useShell.getState().pushClosedTab(tab)
    void window.aster.tabs.close(id)
  }

  // Drag state is renderer-local: main receives one finished target, not a stream of moves. `dragOver`
  // is a key ('pinned', 'tab:3', 'group:g1', 'ungrouped') used only to draw the row the cursor is over.
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  /** The organise dialog is open. Its proposal lives in main, not here. */
  const [organizing, setOrganizing] = useState(false)
  const beginDrag = (id: number): void => {
    setDraggingId(id)
    setDragOver(null)
  }
  const dragHover = (key: string) => (event: React.DragEvent): void => {
    if (draggingId === null) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setDragOver(key)
  }
  const dragDrop = (target: DropTarget) => (event: React.DragEvent): void => {
    if (draggingId === null) return
    event.preventDefault()
    event.stopPropagation()
    void window.aster.tabs.move(draggingId, target)
    setDraggingId(null)
    setDragOver(null)
  }
  const endDrag = (): void => {
    setDraggingId(null)
    setDragOver(null)
  }

  // The preview is state, not a portal: it lives beside the list it describes and disappears with it.
  const [peek, setPeek] = useState<PeekTarget | null>(null)
  // Stable identity: Peek's capture effect keys on this prop, and an inline arrow would re-run the
  // effect on every Sidebar render, cancelling an in-flight capture and never asking again.
  const peekCapture = useCallback((id: number) => {
    // The hover card wants the small cached capture (`aster:preview:get`): 640 wide, http(s) only, and an empty
    // image comes back as null so no blank card is ever drawn.
    return window.aster.life.preview(id).then((result) => (result === null ? null : { tabId: id, dataUrl: result.dataUrl }))
  }, [])
  /**
   * Rows animate in only after the sidebar's first paint (see motion-live.ts): opening the window
   * must not play the entrance on all fifty rows, while a tab, a pin or a group's rows that joins
   * later does.
   */
  const motionLive = useMotionLive()

  return (
    <aside className="sidebar">
      {/* The space switcher lives in the topbar, aligned over this column: it names the set of tabs
          the sidebar is showing, and putting it at the top of the workspace let it collide with the
          window controls there. The toolbar starts the sidebar's own content. */}
      <SidebarToolbar />
      <div className={`sidebar-scroll${motionLive ? ' motion-live' : ''}`}>
        {/* Saved pages sit on top of the tab list: the sidebar's own column is where the reviews put
            them, and the empty strip under the address bar is gone (see pins.tsx). */}
        <Pins />
        <GroupPanels />

        {/* Pinned tabs: live tabs drawn as tiles. The strip is a drop target even when empty, because
            "pin something" needs a place to aim at before the first pin exists. */}
        <div
          className={`pinned-strip${dragOver === 'pinned' ? ' drop-target' : ''}`}
          role="list"
          aria-label={t('chrome.pinnedStrip')}
          onDragOver={dragHover('pinned')}
          onDrop={dragDrop({ pinned: true, groupId: null, beforeId: null })}
        >
          {pinnedTabs.length === 0 ? (
            <span className="pinned-empty">{t('chrome.pinnedEmpty')}</span>
          ) : (
            pinnedTabs.map((tab) => (
              <PinnedTile
                key={tab.id}
                tab={tab}
                active={tab.id === activeId}
                selected={selectedTabIds.includes(tab.id)}
                dragging={draggingId === tab.id}
                dropTarget={dragOver === 'pinned:' + tab.id}
                onActivate={(event) => pick(tab.id, event)}
                onClose={() => close(tab.id)}
                onMenu={(event, target) => tabMenu.open(event, { tabId: target.id, context: tabMenuContext(target) })}
                onDragStart={() => beginDrag(tab.id)}
                onDragOver={dragHover('pinned:' + tab.id)}
                onDrop={dragDrop({ pinned: true, groupId: null, beforeId: tab.id })}
                onDragEnd={endDrag}
              />
            ))
          )}
        </div>

        <div
          className={`group-label ungroup-drop${dragOver === 'ungrouped' ? ' drop-target' : ''}`}
          onDragOver={dragHover('ungrouped')}
          onDrop={dragDrop({ pinned: false, groupId: null, beforeId: null })}
        >
          <span>{t('chrome.yourTabs')}</span>
          <button
            type="button"
            className="group-new"
            title={t('chrome.groupNew')}
            aria-label={t('chrome.groupNew')}
            onClick={() => run('tabs:groupNew')}
          >
            +
          </button>
          {/* Opens a proposal. It does not organise anything: the dialog is where the decision is. */}
          <button
            type="button"
            className="group-new"
            title={t('organize.title')}
            aria-label={t('organize.title')}
            onClick={() => setOrganizing(true)}
          >
            <Wand2 aria-hidden="true" size={13} strokeWidth={1.5} />
          </button>
        </div>
        <div className="tab-list">
          {ungrouped.map((tab) => (
            <TabRow
              key={tab.id}
              tab={tab}
              active={tab.id === activeId}
              selected={selectedTabIds.includes(tab.id)}
              access={accessFor(tab)}
              presence={presence[tab.id]}
              dragging={draggingId === tab.id}
              dropTarget={dragOver === 'tab:' + tab.id}
              onActivate={(event) => pick(tab.id, event)}
              onClose={() => close(tab.id)}
              onToggleOwnership={() => void toggleOwnership(tab)}
              onMenu={(event, target) => tabMenu.open(event, { tabId: target.id, context: tabMenuContext(target) })}
              onPeek={setPeek}
              onDragStart={() => beginDrag(tab.id)}
              onDragOver={dragHover('tab:' + tab.id)}
              onDrop={dragDrop({ pinned: false, groupId: null, beforeId: tab.id })}
              onDragEnd={endDrag}
            />
          ))}
        </div>

        {sections.map(({ group, tabs: groupTabs }) => (
          <div key={group.id} className="group-section">
            <GroupHeader
              group={group}
              count={groupTabs.length}
              onToggle={() => void window.aster.groups.setCollapsed(group.id, !group.collapsed)}
              onMenu={(event) => groupMenu.open(event, group.id)}
              onDragOver={dragHover('group:' + group.id)}
              onDrop={dragDrop({ pinned: false, groupId: group.id, beforeId: null })}
              dropTarget={dragOver === 'group:' + group.id}
            />
            {group.collapsed ? null : (
              <div className="tab-list">
                {groupTabs.map((tab) => (
                  <TabRow
                    key={tab.id}
                    tab={tab}
                    active={tab.id === activeId}
                    selected={selectedTabIds.includes(tab.id)}
                    access={accessFor(tab)}
                    presence={presence[tab.id]}
                    dragging={draggingId === tab.id}
                    dropTarget={dragOver === 'tab:' + tab.id}
                    onActivate={(event) => pick(tab.id, event)}
                    onClose={() => close(tab.id)}
                    onToggleOwnership={() => void toggleOwnership(tab)}
                    onMenu={(event, target) => tabMenu.open(event, { tabId: target.id, context: tabMenuContext(target) })}
                    onPeek={setPeek}
                    onDragStart={() => beginDrag(tab.id)}
                    onDragOver={dragHover('tab:' + tab.id)}
                    onDrop={dragDrop({ pinned: false, groupId: group.id, beforeId: tab.id })}
                    onDragEnd={endDrag}
                  />
                ))}
              </div>
            )}
          </div>
        ))}

        {/* Agent groups are unchanged: the agent's own label is not a user group, and merging the two
            would make take-over/hand-back move a tab between two systems that mean different things. */}
        {agentGroups.map((group) => (
          <div key={group}>
            <div className="group-label">{group}</div>
            <div className="tab-list">
              {tabs.filter((tab) => tab.agent && tab.group === group).map((tab) => (
                <TabRow
                  key={tab.id}
                  tab={tab}
                  active={tab.id === activeId}
                  selected={selectedTabIds.includes(tab.id)}
                  access={accessFor(tab)}
                  presence={presence[tab.id]}
                  onActivate={() => activate(tab.id)}
                  onClose={() => close(tab.id)}
                  onToggleOwnership={() => void toggleOwnership(tab)}
                  onMenu={(event, target) => tabMenu.open(event, { tabId: target.id, context: tabMenuContext(target) })}
                  onPeek={setPeek}
                />
              ))}
            </div>
          </div>
        ))}

        <button className="new-tab" onClick={() => void window.aster.tabs.create({})} type="button">
          <PlusIcon />
          {t('chrome.newTab')}
        </button>
      </div>

      {/* One 32px row instead of three label/value rows: the three things are entry points, not
          statistics, and a status row each made the foot heavier than the list above it. */}
      <footer className="sidebar-foot">
        {testHooks ? (
          <div className="sidebar-debug">
            <TabRow
              tab={{
                id: DEBUG_TAB_ID,
                title: 'debug: \u89e6\u53d1\u63a5\u7ba1\u5931\u8d25',
                url: '',
                displayUrl: 'aster://debug',
                loading: false,
                canGoBack: false,
                canGoForward: false,
                agent: false,
                group: '',
                color: 'transparent',
                crashed: false
              }}
              active={false}
              selected={false}
              access={tabAccess[DEBUG_TAB_ID] ?? null}
              presence={undefined}
              onActivate={triggerDebugFailure}
              onClose={() => setTabAccess(DEBUG_TAB_ID, { busy: false, error: null })}
              onToggleOwnership={triggerDebugFailure}
              onMenu={(event, target) => tabMenu.open(event, { tabId: target.id, context: tabMenuContext(target) })}
              onPeek={setPeek}
            />
          </div>
        ) : null}
        <div className="foot-bar">
          <button
            className="foot-icon"
            onClick={() => setSettingsOpen(true)}
            title={t('sidebar.skillSuggestions')}
            aria-label={t('sidebar.skillSuggestions')}
            type="button"
          >
            <Sparkles aria-hidden="true" size={16} strokeWidth={1.8} />
            {suggestionCount > 0 ? <span className="foot-badge">{suggestionCount}</span> : null}
          </button>
          <button className="foot-model" onClick={() => setSettingsOpen(true)} title={footModelText} type="button">
            {footModelText}
          </button>
          <button
            className="foot-icon"
            onClick={() => setSettingsOpen(true)}
            title={t('settings.title')}
            aria-label={t('settings.title')}
            type="button"
          >
            <Settings2 aria-hidden="true" size={16} strokeWidth={1.8} />
          </button>
        </div>
      </footer>

      {/**
        * The hover preview. It was imported and never placed, so hovering a tab captured a picture and
        * threw it away - the same shape as a module with no caller, and invisible from the outside.
        *
        * Rendered unconditionally: the card owns its own 80ms exit after `peek` goes null, so gating
        * the mount on the target would remove it before it could leave.
        */}
      <Peek capture={peekCapture} target={peek}
      />

      {/* The organise dialog: a proposal the person decides on. Its state is local because nothing
          outlives the dialog except the undo, which main holds. */}
      {organizing ? <OrganizeTabs onClose={() => setOrganizing(false)} /> : null}

      {/* One menu instance for the whole sidebar, whichever surface opened it. Two mounts would let a
          tab menu and a group menu stand open together, and the gate that counts mounts would be right
          to call that a surface rendered twice. */}
      {tabMenu.menu !== null || groupMenu.menu !== null ? (
        <ContextMenu
          items={tabMenu.menu !== null ? tabMenu.items : groupMenu.items}
          onClose={() => {
            tabMenu.close()
            groupMenu.close()
          }}
          onPick={(item) => {
            if (tabMenu.menu !== null) runTabItem(item, tabMenu.menu.tabId, run)
            else if (groupMenu.menu !== null) runGroupItem(item, groupMenu.menu.groupId, run)
          }}
          point={(tabMenu.menu ?? groupMenu.menu)!.point}
        />
      ) : null}
    </aside>
  )
}

export function Topbar() {
  const tabs = useShell((state) => state.tabs)
  const activeId = useShell((state) => state.activeId)
  const maximized = useShell((state) => state.maximized)
  const agentOpen = useShell((state) => state.agentOpen)
  const windowKind = useShell((state) => state.windowKind)
  const setAgentOpen = useShell((state) => state.setAgentOpen)
  const activeTab = tabs.find((tab) => tab.id === activeId)
  /** The shell draws this tab's page itself, so there is no document for reload to fetch again. */
  const shellDrawnPage = activeTab?.shellPage !== undefined
  const run = useAction()
  const [address, setAddress] = useState('')
  const [suggestRows, setSuggestRows] = useState<SuggestionRow[]>([])
  const [suggestIndex, setSuggestIndex] = useState(-1)
  /** Every request gets a number; an answer for an older number is dropped instead of applied late. */
  const suggestSeq = useRef(0)
  const addressFocusSignal = useShell((state) => state.addressFocusSignal)
  const inputRef = useRef<HTMLInputElement>(null)
  const t = useTranslate()
  const language = useLanguage()
  // One lookup for the pin row and its two attributes: it is `tabs:unpin` while the tab is pinned.
  const pinAction = actionById(activeTab?.pinned === true ? 'tabs:unpin' : 'tabs:pin')
  const [siteTrust, setSiteTrust] = useState<PanelTrust | null>(null)
  const [siteOpen, setSiteOpen] = useState(false)
  const suggestions = useShell((state) => state.suggestions)
  const setSuggestions = useShell((state) => state.setSuggestions)
  const [offerOpen, setOfferOpen] = useState(false)
  // Both of these are drawn under the address bar, which is inside the page's rectangle: while they are
  // open the page view steps aside (`page-layers.ts` says why the two that matter are these).
  const suggestOpen = shouldShowList(address, suggestRows)
  useCoversPage(suggestOpen)
  useCoversPage(offerOpen)
  const [offerBusy, setOfferBusy] = useState(false)
  const [offerPick, setOfferPick] = useState<SchedulePick>(NO_SCHEDULE)
  const siteHost = (() => {
    try {
      return new URL(activeTab?.url ?? '').hostname.replace(/^www\./, '')
    } catch {
      return ''
    }
  })()
  const siteOffer = offerForSite(suggestions, siteHost)
  /** Same rule as the suggestion list: an answer for an older tab is dropped, not drawn late. */
  const siteSeq = useRef(0)
  /**
   * Whether the page in the bar is already saved, and for which url.
   *
   * The url is part of the state on purpose: a check that started on page A and lands after the user
   * moved to page B must not light the star on B. Storing the url makes the stale answer fail its own
   * comparison instead of needing a third "busy" flag.
   */
  const [bookmarked, setBookmarked] = useState<string | null>(null)
  /** The saved title, so the bar can name what is in the library rather than what the tab renamed itself to. */
  const [bookmarkedTitle, setBookmarkedTitle] = useState('')
  const [bookmarkedAddedAt, setBookmarkedAddedAt] = useState(0)
  const [bookmarkedIndex, setBookmarkedIndex] = useState(0)
  const [editTitle, setEditTitle] = useState<string | null>(null)
  const starNotice = useShell((state) => state.starNotice)
  const showStarNotice = useShell((state) => state.showStarNotice)
  const dismissStarNotice = useShell((state) => state.dismissStarNotice)
  const holdStarNotice = useShell((state) => state.holdStarNotice)
  const releaseStarNotice = useShell((state) => state.releaseStarNotice)
  const showToast = useShell((state) => state.showToast)
  const pageUrl = activeTab?.displayUrl ?? ''
  const bookmarkable = /^https?:\/\//i.test(pageUrl)

  useEffect(() => {
    let live = true
    if (!bookmarkable) {
      setBookmarked(null)
      return () => {
        live = false
      }
    }
    void window.aster.bookmarks
      .list()
      .then((rows) => {
        if (!live) return
        const index = rows.findIndex((row) => row.url === pageUrl)
        const saved = index >= 0 ? rows[index] : undefined
        setBookmarked(saved === undefined ? null : pageUrl)
        setBookmarkedTitle(saved?.title ?? '')
        setBookmarkedAddedAt(saved?.addedAt ?? 0)
        setBookmarkedIndex(Math.max(index, 0))
      })
      .catch(() => {
        // No answer is not "not saved": leaving the star empty is the honest default, because a filled
        // star that deletes nothing is worse than an empty one that adds.
        if (live) setBookmarked(null)
      })
    return () => {
      live = false
    }
  }, [pageUrl, bookmarkable])

  // Ctrl+D and the toast's undo change the library without going through this component. Main broadcasts
  // the result; without reading it here, an undone bookmark would be on disk while the star stayed hollow.
  useEffect(() => {
    return window.aster.onEvent((event) => {
      if (event.type !== 'ux') return
      if (event.notice.kind === 'bookmark-added' && event.notice.url === pageUrl) {
        setBookmarked(pageUrl)
        setBookmarkedTitle(event.notice.title)
        setBookmarkedAddedAt(event.notice.addedAt)
        setBookmarkedIndex(0)
      } else if (event.notice.kind === 'bookmark-removed' && event.notice.url === pageUrl) {
        setBookmarked(null)
        setBookmarkedTitle('')
        setBookmarkedAddedAt(0)
      }
    })
  }, [pageUrl])

  const toggleBookmark = (): void => {
    if (!bookmarkable) return
    // The star's label is Save when hollow and Remove when filled; the action has to be the same verb.
    // It used to re-open the "saved" bar instead, so pressing a control labelled Remove did not remove.
    if (bookmarked === pageUrl) {
      removeBookmark()
      return
    }
    void window.aster.bookmarks
      .add(pageUrl, activeTab?.title || pageUrl)
      .then((saved) => {
        if (saved === null) {
          setBookmarked(null)
          showStarNotice('failed', pageUrl, activeTab?.title || pageUrl)
          return
        }
        setBookmarked(saved.url)
        setBookmarkedTitle(saved.title)
        setBookmarkedAddedAt(saved.addedAt)
        setBookmarkedIndex(0)
        // Main also broadcasts this for Ctrl+D. Showing it here as well covers a preload that predates
        // the broadcast and makes the response immediate; a second notice only restarts the same bar.
        showStarNotice('saved', saved.url, saved.title)
      })
      .catch(() => {
        setBookmarked(null)
        showStarNotice('failed', pageUrl, activeTab?.title || pageUrl)
      })
  }

  const removeBookmark = (): void => {
    const title = bookmarkedTitle || activeTab?.title || pageUrl
    const addedAt = bookmarkedAddedAt || Date.now()
    const index = bookmarkedIndex
    void window.aster.bookmarks
      .remove(pageUrl)
      .then((removed) => {
        if (!removed) {
          // Not found or not written: either way the star must not claim it removed anything.
          showStarNotice('remove-failed', pageUrl, title)
          return
        }
        setBookmarked(null)
        setBookmarkedTitle('')
        setBookmarkedAddedAt(0)
        setEditTitle(null)
        if (starNotice !== null) dismissStarNotice(starNotice.id)
        const undo = (): Promise<void> =>
          undoOrReport(
            async () => {
              const restored = await window.aster.bookmarks.restore({ url: pageUrl, title, addedAt }, index)
              return restored !== null
            },
            () => showToast(t('toast.undoFailed'), { label: t('toast.retry'), run: undo })
          )
        showToast(t('toast.bookmarkRemoved', { title }), {
          label: t('toast.undo'),
          run: undo
        })
      })
      .catch(() => showStarNotice('remove-failed', pageUrl, title))
  }

  const saveBookmarkTitle = (): void => {
    const clean = editTitle?.trim() ?? ''
    setEditTitle(null)
    if (clean === '' || clean === bookmarkedTitle) return
    void window.aster.bookmarks
      .add(pageUrl, clean)
      .then((saved) => {
        if (saved === null) {
          showStarNotice('failed', pageUrl, clean)
          return
        }
        setBookmarked(saved.url)
        setBookmarkedTitle(saved.title)
        setBookmarkedAddedAt(saved.addedAt)
        setBookmarkedIndex(0)
        showStarNotice('saved', saved.url, saved.title)
      })
      .catch(() => showStarNotice('failed', pageUrl, clean))
  }

  // The 2.5s expiry belongs to the store, so it survives any re-render here. Editing pauses it; leaving
  // the mode gives it back. Without the pause a title being typed would vanish mid-word.
  useEffect(() => {
    if (starNotice === null) return
    if (editTitle !== null) holdStarNotice(starNotice.id)
    else releaseStarNotice(starNotice.id)
  }, [starNotice?.id, editTitle])

  // An edit that is never submitted would hold the bar forever. Fifteen seconds is long after the
  // point someone would have typed a title, and short enough that the bar is not permanent furniture.
  useEffect(() => {
    if (editTitle === null) return
    const timer = window.setTimeout(() => setEditTitle(null), 15_000)
    return () => window.clearTimeout(timer)
  }, [editTitle])

  // A press anywhere outside the bar puts it away. This is also what keeps a stale bar from sitting
  // over the row it belongs to: the next press hits the control, not the notice.
  useEffect(() => {
    if (starNotice === null) return
    const away = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('.bookmark-bar') !== null || target.closest('.star') !== null) return
      dismissStarNotice(starNotice.id)
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [starNotice?.id])

  // A bar about page A must not survive the move to page B.
  useEffect(() => {
    setEditTitle(null)
    if (starNotice !== null && starNotice.url !== pageUrl) dismissStarNotice(starNotice.id)
  }, [pageUrl])

  // Ctrl+L and the palette both ask for the address bar by bumping a counter; a counter rather
  // than a boolean so a second request while it is already focused still selects the text again.
  useEffect(() => {
    if (addressFocusSignal === 0) return
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [addressFocusSignal])
  // Shape, not equality: Chromium reports the loaded form 'aster://newtab/', so comparing against
  // the constant 'aster://newtab' never matched and the raw internal URL showed in the field.
  const addressValue = isNewTabUrl(activeTab?.displayUrl) ? '' : activeTab?.displayUrl ?? ''

  useEffect(() => {
    setAddress(addressValue)
  }, [activeId, addressValue])

  // The verdict is asked for when the panel opens and again when the tab changes under it. A failed
  // ask becomes `null`, which the panel draws as "no answer yet" - never as safe.
  useEffect(() => {
    if (!siteOpen || activeId === null || activeId === undefined) return
    const seq = ++siteSeq.current
    void window.aster.site
      .trust(activeId)
      .then((answer) => {
        if (seq === siteSeq.current) setSiteTrust(answer)
      })
      .catch(() => {
        if (seq === siteSeq.current) setSiteTrust(null)
      })
  }, [siteOpen, activeId])

  const navigate = () => {
    if (address.trim()) void window.aster.tabs.navigate(activeId ?? undefined, address)
    inputRef.current?.blur()
  }

  /**
   * Suggestions: history now, engine later, and neither may overwrite the other's newer answer.
   *
   * The sequence number is what makes a slow answer harmless: two requests are in flight while someone types,
   * and the older one usually comes back second. Applying it would reorder the list under the cursor.
   */
  useEffect(() => {
    const query = address.trim()
    const seq = (suggestSeq.current += 1)
    if (!worthSuggesting(query)) {
      setSuggestRows([])
      setSuggestIndex(-1)
      return
    }
    let historyRows: HistoryLike[] = []
    let engineRows: string[] = []
    let closed = false
    const apply = () => {
      if (closed || seq !== suggestSeq.current) return
      setSuggestRows(buildRows(historyRows, engineRows))
      setSuggestIndex(-1)
    }
    // A short delay: typing three characters must not fire three requests, and the local answer is fast
    // enough that the dropdown appears while the user is still in the word.
    const timer = setTimeout(() => {
      void window.aster.history
        .suggest({ query, limit: 8 })
        .then((visits) => {
          historyRows = visits.map((visit) => ({ url: visit.url, title: visit.title }))
          apply()
        })
        .catch(() => {
          // No history is a normal state on a fresh profile, not an error worth showing.
          apply()
        })
      const engine = window.aster.suggest
      if (engine !== undefined) {
        void engine
          .query(query)
          .then((phrases) => {
            engineRows = phrases
            apply()
          })
          .catch(() => undefined)
      }
    }, 80)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [address])

  const closeSuggestions = () => {
    setSuggestRows([])
    setSuggestIndex(-1)
  }

  const dismissSiteOffer = (): void => {
    if (siteOffer === undefined) return
    setOfferOpen(false)
    void window.aster.skills
      .dismissSuggestion(siteOffer.id)
      .then((view) => {
        if (view) setSuggestions(view)
      })
      .catch(() => undefined)
  }

  /**
   * Save the offer as a skill here, and (for Try) run it once.
   *
   * This bar has no chat to write a card into, so the background writer does it (`skills.offer`); the
   * undo toast removes what it made. A skill with required fields cannot run from here: the composer's
   * card opens with its fields to fill instead of sending a prompt that would lack them.
   */
  const takeSiteOffer = (tried: boolean): void => {
    if (siteOffer === undefined || offerBusy) return
    const offer = siteOffer
    setOfferBusy(true)
    const schedule = pickToSchedule(offerPick)
    void window.aster.skills
      .offer({
        offerId: offer.id,
        text: offer.text,
        ...(offer.site === undefined ? {} : { site: offer.site }),
        count: offer.count,
        chats: offer.chats,
        ...(schedule === undefined ? {} : { schedule })
      })
      .then((result) => {
        setSuggestions(result.view)
        // Still open on purpose: a writer that ran out of time wrote nothing wrong, so the offer is
        // exactly as usable as it was a minute ago.
        if (result.outcome === 'timedOut') {
          showToast(t('skills.offer.writeTimeout', { seconds: result.seconds }))
          return
        }
        if (result.outcome === 'badOutput') {
          showToast(t('skills.offer.writeBadOutput'))
          return
        }
        if (result.outcome === 'notOne') {
          showToast(t('skills.noticed.notOne'))
          return
        }
        setOfferOpen(false)
        showToast(t(tried ? 'skills.offer.triedToast' : 'skills.offer.savedToast', { name: result.name }), {
          label: t('toast.undo'),
          run: () => void window.aster.skills.remove(result.name).catch(() => undefined)
        })
        if (tried) {
          void runSavedSkill(result.name, t('runCard.prompt', { name: result.name })).catch(() => {
            showToast(t('skills.offer.runFailed'))
          })
        }
      })
      .catch(() => showToast(t('skills.offer.writeFailed')))
      .finally(() => setOfferBusy(false))
  }

  const chooseRow = (value: string) => {
    closeSuggestions()
    if (address.trim() && value) void window.aster.tabs.navigate(activeId ?? undefined, value)
    inputRef.current?.blur()
  }

  return (
    <header className="topbar">
      <div className="topbar-main">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3 17 14 6l7 7-11 11z" /><path d="M14 6 7 3l-4 4 11 3z" /></svg>
          </span>
          <span className="brand-name">Aster</span>
          {/* The space switcher is the sidebar's header, not a workspace row: this column is the
              sidebar's width, and the window controls sit on the same 46px band at the right. */}
          <SpacesBar />
        </div>

        {/* One control, not a strip: pinning is a tab action, so it reuses the action table's
            `tabs:pin` / `tabs:unpin` (the same rows the tab menu and the palette run). */}
        <button
          aria-label={pinAction === undefined ? undefined : actionLabel(pinAction, language)}
          aria-pressed={activeTab?.pinned === true}
          className={`nav-button pin-tab${activeTab?.pinned === true ? ' on' : ''}`}
          data-disabled-reason={
            activeTab === undefined
              ? t('menu.reason.noTab')
              : activeTab.agent
                ? t('menu.reason.agentTab')
                : undefined
          }
          disabled={activeTab === undefined || activeTab.agent === true}
          onClick={() => run(activeTab?.pinned === true ? 'tabs:unpin' : 'tabs:pin')}
          title={pinAction === undefined ? undefined : actionLabel(pinAction, language)}
          type="button"
        >
          <PinIcon aria-hidden="true" fill={activeTab?.pinned === true ? 'currentColor' : 'none'} size={15} strokeWidth={1.8} />
        </button>

        <div className="navbar">
          <button
            aria-label={t('chrome.back')}
            className="nav-button"
            data-disabled-reason={!activeTab?.canGoBack ? t('chrome.noBack') : undefined}
            disabled={!activeTab?.canGoBack}
            onClick={() => void window.aster.tabs.back(activeId ?? undefined)}
            type="button"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
          </button>
          <button
            aria-label={t('chrome.forward')}
            className="nav-button"
            data-disabled-reason={!activeTab?.canGoForward ? t('chrome.noForward') : undefined}
            disabled={!activeTab?.canGoForward}
            onClick={() => void window.aster.tabs.forward(activeId ?? undefined)}
            type="button"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M12 5l7 7-7 7" /></svg>
          </button>
          {/* A shell page has no document, so reload is grey and says why. The sentence is the same
              key the reason tip uses (`chrome.noReload`): the tip is clamped into the topbar now, so it
              reaches this row and a second native tooltip would only repeat it. */}
          <button
            aria-label={activeTab?.loading ? t('chrome.stopLoading') : t('chrome.reload')}
            className="nav-button"
            data-disabled-reason={shellDrawnPage ? t('chrome.noReload') : undefined}
            disabled={shellDrawnPage}
            onClick={() => (activeTab?.loading ? void window.aster.tabs.stop(activeId ?? undefined) : void window.aster.tabs.reload(activeId ?? undefined))}
            type="button"
          >
            {activeTab?.loading ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6h12v12H6z" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /></svg>
            )}
          </button>

          <div className="address-wrap">
            {/* Opens the certificate panel. It carries no verdict of its own: the icon is a lock
                whether or not the connection is one, and the panel says which. */}
            <button
              aria-expanded={siteOpen}
              aria-label={t('site.panel.label')}
              className="nav-button"
              disabled={activeId === null || activeId === undefined}
              onClick={() => {
                setSiteTrust(null)
                setSiteOpen((open) => !open)
              }}
              type="button"
            >
              <svg
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                viewBox="0 0 24 24"
              >
                <rect height="9" rx="2" width="14" x="5" y="11" />
                <path d="M8 11V8a4 4 0 0 1 8 0v3" />
              </svg>
            </button>
            <label className="address">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="4" y="10" width="16" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>
              <input
                aria-autocomplete="list"
                aria-expanded={suggestOpen}
                autoComplete="off"
                onChange={(event) => setAddress(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    setSuggestIndex(nextIndex(suggestIndex, suggestRows.length, 1))
                    return
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    setSuggestIndex(nextIndex(suggestIndex, suggestRows.length, -1))
                    return
                  }
                  if (event.key === 'Escape') {
                    closeSuggestions()
                    return
                  }
                  if (event.key === 'Enter') {
                    // A highlighted row wins; with no highlight the address bar's own rule decides, which is
                    // why enterTarget returns null instead of repeating the typed text.
                    const target = enterTarget(suggestRows, suggestIndex)
                    if (target !== null) chooseRow(target)
                    else navigate()
                  }
                }}
                placeholder={t('chrome.addressPlaceholder')}
                ref={inputRef}
                spellCheck={false}
                value={address}
              />
            </label>
            {siteOffer !== undefined ? (
              <div className="address-offer">
                <button
                  aria-expanded={offerOpen}
                  aria-label={t('sidebar.skillSuggestions')}
                  className="nav-button sparkle"
                  disabled={offerBusy}
                  onClick={() => setOfferOpen((open) => !open)}
                  title={t('suggestions.whySite', { count: siteOffer.recentCount, site: siteOffer.site ?? siteHost })}
                  type="button"
                >
                  <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>
                </button>
                {offerOpen ? (
                  <div className="address-offer-card" role="dialog">
                    <p>{t('suggestions.whySite', { count: siteOffer.recentCount, site: siteOffer.site ?? siteHost })}</p>
                    <p className="address-offer-text">{siteOffer.text}</p>
                    {/* Same sentence the skills page puts on its card, and the same key: a wait that says
                        nothing but "disabled" is the "grey and unexplained" shape this round is about. */}
                    {offerBusy ? <p className="address-offer-status" role="status">{t('skills.noticed.writing')}</p> : null}
                    <div className="address-offer-actions">
                      <SkillSchedulePicker
                        disabled={offerBusy}
                        onChange={setOfferPick}
                        pick={offerPick}
                      />
                      <button className="skills-button" disabled={offerBusy} onClick={() => takeSiteOffer(true)} type="button">
                        {t('skills.offer.tryIt')}
                      </button>
                      <button className="skills-action" disabled={offerBusy} onClick={() => takeSiteOffer(false)} type="button">
                        {t('skills.offer.save')}
                      </button>
                      <button className="skills-action" onClick={dismissSiteOffer} type="button">
                        {t('skills.offer.dismiss')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            <MediaButton tabId={activeId ?? undefined} />
            {/* Save/unsave. Disabled rather than hidden on internal pages: a control that comes and goes
                moves the address field under the cursor, and the address field is the one thing on this
                row that must not move. */}
            <button
              aria-label={bookmarked === pageUrl && bookmarkable ? t('bookmark.remove') : t('bookmark.save')}
              aria-pressed={bookmarked === pageUrl && bookmarkable}
              className={`nav-button star${bookmarked === pageUrl && bookmarkable ? ' on' : ''}`}
              data-disabled-reason={!bookmarkable ? t('chrome.starInternal') : undefined}
              disabled={!bookmarkable}
              onClick={toggleBookmark}
              title={bookmarked === pageUrl && bookmarkable ? t('bookmark.remove') : t('bookmark.save')}
              type="button"
            >
              <Star
                aria-hidden="true"
                fill={bookmarked === pageUrl && bookmarkable ? 'currentColor' : 'none'}
                size={16}
                strokeWidth={2}
              />
            </button>
            {starNotice !== null && starNotice.url === pageUrl ? (
              <div className="bookmark-bar" role="status">
                {starNotice.kind === 'failed' ? (
                  <span className="bookmark-bar-text">{t('bookmark.failed')}</span>
                ) : starNotice.kind === 'remove-failed' ? (
                  <span className="bookmark-bar-text">{t('bookmark.removeFailed')}</span>
                ) : editTitle !== null ? (
                  <form
                    className="bookmark-bar-edit"
                    onSubmit={(event) => {
                      event.preventDefault()
                      saveBookmarkTitle()
                    }}
                  >
                    <input
                      aria-label={t('bookmark.edit')}
                      autoFocus
                      onChange={(event) => setEditTitle(event.target.value)}
                      value={editTitle}
                    />
                    <button type="submit">{t('chrome.save')}</button>
                    <button type="button" onClick={() => setEditTitle(null)}>{t('chrome.cancel')}</button>
                  </form>
                ) : (
                  <>
                    <span className="bookmark-bar-text">{t('bookmark.saved', { title: starNotice.title })}</span>
                    <button type="button" onClick={() => setEditTitle(starNotice.title)}>{t('bookmark.edit')}</button>
                    <button type="button" onClick={removeBookmark}>{t('bookmark.remove')}</button>
                  </>
                )}
              </div>
            ) : null}
            {siteOpen ? <SitePanel onClose={() => setSiteOpen(false)} trust={siteTrust} /> : null}
            {suggestOpen ? (
              <ul className="address-suggest" role="listbox">
                {suggestRows.map((row, index) => (
                  <li key={row.key}>
                    {/* onMouseDown, not onClick: the input loses focus first and the list unmounts before a
                        click can land, which is the classic "the dropdown disappears when I click it". */}
                    <button
                      className="palette-row"
                      data-active={index === suggestIndex}
                      onMouseDown={(event) => {
                        event.preventDefault()
                        chooseRow(row.value)
                      }}
                      role="option"
                      type="button"
                    >
                      <span className="palette-label">{row.text}</span>
                      {row.kind === 'search' ? <span className="palette-detail">{t('chrome.searchKind')}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </div>

      {/* Pins moved into the sidebar's own column (see pins.tsx). This row used to be a second
          toolbar here: one dashed "pin this page" button in a full-width strip. */}
      <div className="top-actions">
        {windowKind === 'regular' ? (
          <button className={`agent-toggle${agentOpen ? ' on' : ''}`} aria-label={t('chrome.agentPanelToggle')} onClick={() => setAgentOpen(!agentOpen)} type="button">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 3l7 4v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V7z" /></svg>
            Agent
          </button>
        ) : null}

        <div className="window-controls">
          <button aria-label={t('chrome.minimize')} className="window-button" onClick={() => void window.aster.window.minimize()} type="button">
            <svg viewBox="0 0 24 24"><path d="M4 12h16" stroke="currentColor" strokeWidth="1.8" /></svg>
          </button>
          <button aria-label={maximized ? t('chrome.restore') : t('chrome.maximize')} className="window-button" onClick={() => void window.aster.window.maximize()} type="button">
            {maximized ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="8" y="4" width="12" height="12" rx="2" /><path d="M16 20H4V8" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
            )}
          </button>
          <button aria-label={t('chrome.closeWindow')} className="window-button close" onClick={() => void window.aster.window.close()} type="button">
            <svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5 5 19" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        </div>
      </div>
    </header>
  )
}



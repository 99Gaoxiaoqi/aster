import { useEffect, useRef, useState } from 'react'
import { resolveOwnership, useShell, type TabAccess, type TabPresence } from './store'
import { useAction } from './command-palette'
import { ContextMenu, runTabItem, tabMenuContext, useTabContextMenu } from './context-menu'
import { readableError } from './surface-error'
import { Peek, type PeekTarget } from './peek'
import { buildRows, enterTarget, nextIndex, shouldShowList, type HistoryLike, type SuggestionRow } from './address-suggest'
import { worthSuggesting } from '../../shared/search-suggest'
import { Pins } from './pins'
import { SidebarToolbar } from './sidebar-toolbar'
import { SpacesBar } from './spaces-bar'
import { SitePanel } from './site-panel'
import type { PanelTrust } from './site-panel-model'

// Chromium resolves 'aster://newtab' to 'aster://newtab/' on load, so any comparison against the
// slash-less spelling silently fails. Both spellings are new-tab pages; nothing else is.
const NEW_TAB_PATTERN = /^aster:\/\/newtab(?:\/|[?#]|$)/
const isNewTabUrl = (url: string | undefined): boolean => url !== undefined && NEW_TAB_PATTERN.test(url)
import { planTabGroups, type TabLayout } from '../../shared/tab-groups'
import type { TabInfo, ConfirmAction } from '../../shared/types'
import { useTranslate } from './use-i18n'

const PlusIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
)
const CloseIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
)

/** The synthetic row the test hook draws on. Negative so it can never collide with a real
 *  browser tab id, and so `tabAccess[-1]` is obviously not a tab the user owns. */
const DEBUG_TAB_ID = -1



function TabRow({ tab, active, access, presence, onActivate, onClose, onToggleOwnership, onMenu, onPeek }: {
  tab: TabInfo
  active: boolean
  /** null for a tab the agent never opened: those get no badge and no button, so
   *  ordinary user tabs stay visually unchanged. */
  access: TabAccess | null
  /** What the agent is doing with this tab right now, or undefined when main has said nothing about it. */
  presence: TabPresence | undefined
  onActivate: () => void
  onClose: () => void
  onToggleOwnership: () => void
  /** Right-click opens the shared tab menu; the row only reports where and which tab. */
  onMenu: (event: React.MouseEvent, tab: TabInfo) => void
  /** Reports where the row is, so the preview can sit next to it. Null when the mouse leaves. */
  onPeek: (target: { id: number; title: string; url: string; rect: { top: number; right: number; height: number } } | null) => void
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
      default:
        return ''
    }
  }
  return (
    <button
      className={`tab${active ? ' active' : ''}${tab.agent ? ' agent' : ''}`}
      onClick={onActivate}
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
          const rect = row.getBoundingClientRect()
          onPeek({
            id: tab.id,
            title: tab.title,
            url: tab.displayUrl,
            rect: { top: rect.top, right: window.innerWidth - rect.left + 8, height: rect.height }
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
      title={`${tab.title}\n${tab.displayUrl}`}
      type="button"
    >
      <span className="tab-dot" style={{ backgroundColor: tab.color }} />
      <span className="tab-title">
        {tab.loading ? tab.title || 'Loading…' : tab.title || tab.displayUrl}
        {presence === undefined || presence.state === 'idle' ? null : (
          <span className={`tab-presence ${presence.state}`} title={presence.label}>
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
          <span className={`tab-owner ${access.ownership}`} title={access.ownership === 'user' ? 'This page is yours: the agent cannot drive it' : 'The agent opened this page and is driving it'}>
            {access.ownership === 'user' ? '\u6211\u7684' : 'Agent'}
          </span>
          <span
            className="tab-access"
            onClick={(event) => {
              event.stopPropagation()
              onToggleOwnership()
            }}
            role="button"
            tabIndex={-1}
            title={access.ownership === 'user' ? 'Hand this page back to the agent' : 'Take this page over and drive it yourself'}
          >
            {access.busy ? '\u2026' : access.ownership === 'user' ? '\u4ea4\u8fd8' : '\u63a5\u7ba1'}
          </span>
        </>
      ) : null}
      <span
        className="tab-close"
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

export function Sidebar() {
  const t = useTranslate()

  const tabs = useShell((state) => state.tabs)
  const activeId = useShell((state) => state.activeId)
  const settings = useShell((state) => state.settings)
  const setProviderOpen = useShell((state) => state.setProviderOpen)
  const tabAccess = useShell((state) => state.tabAccess)
  const presence = useShell((state) => state.presence)
  const setTabAccess = useShell((state) => state.setTabAccess)
  /** Set by the preload bridge only when the app started with `ASTER_TEST_HOOKS=1`. Without
   *  it the debug row below does not exist at all - not hidden by CSS, not rendered. */
  // One menu instance for the whole sidebar: two rows each rendering their own would let two
  // menus open at once. The runner is taken without subscribing - App owns the subscription.
  const tabMenu = useTabContextMenu()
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
  // Grouping is a view of `userTabs`, never a filter: `planTabGroups` refuses to group when the sections do
  // not add back up, so a heading can never be drawn over a list that lost a tab.
  const userLayout: TabLayout<(typeof userTabs)[number]> = planTabGroups(userTabs)
  const agentGroups = [...new Set(tabs.filter((tab) => tab.agent).map((tab) => tab.group))]
  const activate = (id: number) => void window.aster.tabs.activate(id)
  const close = (id: number) => {
    // Remembered before the close lands: afterwards main no longer knows the tab existed, and
    // tabs:reopen would have nothing to restore.
    const tab = tabs.find((item) => item.id === id)
    if (tab) useShell.getState().pushClosedTab(tab)
    void window.aster.tabs.close(id)
  }

  // The preview is state, not a portal: it lives beside the list it describes and disappears with it.
  const [peek, setPeek] = useState<PeekTarget | null>(null)

  return (
    <aside className="sidebar">
      {/* Spaces sit above the tab list: switching one changes what the list below is showing. */}
      <SpacesBar />
      {/* Under the space switcher, above the list: both are rows of controls that act on the shell
          rather than on one tab, so they read as one block. */}
      <SidebarToolbar />
      <div className="sidebar-scroll">
        {userLayout.mode === 'grouped' ? (
          userLayout.groups.map((group) => (
            <div key={group.purpose}>
              {/* The heading carries its own count, so the sections can be added up at a glance. */}
              <div className="group-label">{group.heading}</div>
              <div className="tab-list">
                {group.tabs.map((tab) => (
                  <TabRow
                    key={tab.id}
                    tab={tab}
                    active={tab.id === activeId}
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
          ))
        ) : (
          <>
            <div className="group-label">Your tabs</div>
            {/* `inconsistent` means the sections did not add up. Saying so is the point: a flat list that
                silently replaced a broken grouping is the failure this branch exists for. */}
            {userLayout.reason === 'inconsistent' ? (
              <div className="group-label">{t('chrome.groupsUnavailable')}</div>
            ) : null}
            <div className="tab-list">
              {userTabs.map((tab) => (
                <TabRow
                  key={tab.id}
                  tab={tab}
                  active={tab.id === activeId}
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
          </>
        )}

        {agentGroups.map((group) => (
          <div key={group}>
            <div className="group-label">{group}</div>
            <div className="tab-list">
              {tabs.filter((tab) => tab.agent && tab.group === group).map((tab) => (
                <TabRow
                  key={tab.id}
                  tab={tab}
                  active={tab.id === activeId}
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
          New tab
        </button>
      </div>

      <footer className="sidebar-foot">
        {testHooks ? (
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
            access={tabAccess[DEBUG_TAB_ID] ?? null}
            presence={undefined}
            onActivate={triggerDebugFailure}
            onClose={() => setTabAccess(DEBUG_TAB_ID, { busy: false, error: null })}
            onToggleOwnership={triggerDebugFailure}
            onMenu={(event, target) => tabMenu.open(event, { tabId: target.id, context: tabMenuContext(target) })}
            onPeek={setPeek}
          />
        ) : null}
        <button
          className="foot-row"
          onClick={() => {
            const existing = tabs.find((tab) => !tab.agent && tab.displayUrl.startsWith('aster://history'))
            if (existing) void window.aster.tabs.activate(existing.id)
            else void window.aster.tabs.create({ url: 'aster://history', active: true })
          }}
          type="button"
        >
          <span className="foot-label">History</span>
          <span className="model-chip">Local visits</span>
        </button>
        <button className="foot-row" onClick={() => setProviderOpen(true)} type="button">
          <span className="foot-label">Agent model</span>
          <span className="model-chip">
            {settings?.provider.model || 'Not connected'}
          </span>
        </button>
      </footer>

      {/**
        * The hover preview. It was imported and never placed, so hovering a tab captured a picture and
        * threw it away - the same shape as a module with no caller, and invisible from the outside.
        */}
      {peek !== null ? (
        <Peek
          capture={(id) =>
            // The hover card wants the small cached capture (`aster:preview:get`): 640 wide, http(s) only, and an empty
            // image comes back as null so no blank card is ever drawn.
            window.aster.life.preview(id).then((result) => (result === null ? null : { tabId: id, dataUrl: result.dataUrl }))
          }
          target={peek}
        />
      ) : null}

      {tabMenu.menu ? (
        <ContextMenu
          items={tabMenu.items}
          onClose={tabMenu.close}
          onPick={(item) => runTabItem(item, tabMenu.menu!.tabId, run)}
          point={tabMenu.menu.point}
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
  const setAgentOpen = useShell((state) => state.setAgentOpen)
  const activeTab = tabs.find((tab) => tab.id === activeId)
  const [address, setAddress] = useState('')
  const [suggestRows, setSuggestRows] = useState<SuggestionRow[]>([])
  const [suggestIndex, setSuggestIndex] = useState(-1)
  /** Every request gets a number; an answer for an older number is dropped instead of applied late. */
  const suggestSeq = useRef(0)
  const addressFocusSignal = useShell((state) => state.addressFocusSignal)
  const inputRef = useRef<HTMLInputElement>(null)
  const t = useTranslate()
  const [siteTrust, setSiteTrust] = useState<PanelTrust | null>(null)
  const [siteOpen, setSiteOpen] = useState(false)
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
        setBookmarked(rows.some((row) => row.url === pageUrl) ? pageUrl : null)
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

  const toggleBookmark = (): void => {
    if (!bookmarkable) return
    if (bookmarked === pageUrl) {
      void window.aster.bookmarks
        .remove(pageUrl)
        .then((removed) => {
          if (removed) setBookmarked(null)
        })
        .catch(() => undefined)
      return
    }
    void window.aster.bookmarks
      .add(pageUrl, activeTab?.title || pageUrl)
      .then((saved) => {
        if (saved !== null) setBookmarked(saved.url)
      })
      .catch(() => undefined)
  }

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
        </div>

        <div className="navbar">
          <button
            aria-label="Back"
            className="nav-button"
            disabled={!activeTab?.canGoBack}
            onClick={() => void window.aster.tabs.back(activeId ?? undefined)}
            type="button"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
          </button>
          <button
            aria-label="Forward"
            className="nav-button"
            disabled={!activeTab?.canGoForward}
            onClick={() => void window.aster.tabs.forward(activeId ?? undefined)}
            type="button"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M12 5l7 7-7 7" /></svg>
          </button>
          <button
            aria-label={activeTab?.loading ? 'Stop' : 'Reload'}
            className="nav-button"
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
                aria-expanded={shouldShowList(address, suggestRows)}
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
                placeholder="Search the web or enter an address"
                ref={inputRef}
                spellCheck={false}
                value={address}
              />
            </label>
            {/* Save/unsave. Disabled rather than hidden on internal pages: a control that comes and goes
                moves the address field under the cursor, and the address field is the one thing on this
                row that must not move. */}
            <button
              aria-label={bookmarked === pageUrl && bookmarkable ? 'Remove bookmark' : 'Bookmark this page'}
              aria-pressed={bookmarked === pageUrl && bookmarkable}
              className={`nav-button star${bookmarked === pageUrl && bookmarkable ? ' on' : ''}`}
              disabled={!bookmarkable}
              onClick={toggleBookmark}
              title={bookmarked === pageUrl && bookmarkable ? t('bookmark.remove') : t('bookmark.save')}
              type="button"
            >
              <svg
                aria-hidden="true"
                fill={bookmarked === pageUrl && bookmarkable ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                viewBox="0 0 24 24"
              >
                <path d="M12 3.5l2.7 5.5 6 .9-4.35 4.24 1.03 6-5.38-2.83-5.38 2.83 1.03-6L3.3 9.9l6-.9z" />
              </svg>
            </button>
            {siteOpen ? <SitePanel onClose={() => setSiteOpen(false)} trust={siteTrust} /> : null}
            {shouldShowList(address, suggestRows) ? (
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
                      {row.kind === 'search' ? <span className="palette-detail">search</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </div>

      {/* Pins sit under the address row: one click away, and out of the tab list's business. */}
      <Pins />

      <div className="top-actions">
        <button className={`agent-toggle${agentOpen ? ' on' : ''}`} onClick={() => setAgentOpen(!agentOpen)} type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 3l7 4v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V7z" /></svg>
          Agent
        </button>

        <div className="window-controls">
          <button aria-label="Minimize" className="window-button" onClick={() => void window.aster.window.minimize()} type="button">
            <svg viewBox="0 0 24 24"><path d="M4 12h16" stroke="currentColor" strokeWidth="1.8" /></svg>
          </button>
          <button aria-label={maximized ? 'Restore' : 'Maximize'} className="window-button" onClick={() => void window.aster.window.maximize()} type="button">
            {maximized ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="8" y="4" width="12" height="12" rx="2" /><path d="M16 20H4V8" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
            )}
          </button>
          <button aria-label="Close" className="window-button close" onClick={() => void window.aster.window.close()} type="button">
            <svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5 5 19" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        </div>
      </div>
    </header>
  )
}

export function SettingsDialog() {
  const settings = useShell((state) => state.settings)
  const open = useShell((state) => state.providerOpen)
  const setSettingsOpen = useShell((state) => state.setProviderOpen)
  const setSettings = useShell((state) => state.setSettings)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [protocol, setProtocol] = useState<'openai-chat' | 'anthropic-messages'>('openai-chat')
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [grants, setGrants] = useState<Array<{ origin: string; action: ConfirmAction; updatedAt: number }>>([])

  useEffect(() => {
    if (!open) return
    if (settings) {
      setBaseUrl(settings.provider.baseUrl)
      setModel(settings.provider.model)
      setProtocol(settings.provider.protocol)
      setApiKey('')
    }
    setError(null)
    void window.aster.permission.list().then(setGrants).catch(() => undefined)
  }, [open, settings])

  if (!open) return null

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const saved = await window.aster.settings.saveProvider({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        protocol,
        apiKey: apiKey.trim()
      })
      setSettings(saved)
      setSettingsOpen(false)
    } catch (caught) {
      setError(readableError(caught))
    } finally {
      setSaving(false)
    }
  }

  const forget = async (origin: string, action: ConfirmAction) => {
    await window.aster.permission.forget(origin, action)
    setGrants(await window.aster.permission.list())
  }

  return (
    <div className="overlay">
      <form
        aria-label="Agent settings"
        className="dialog"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <h2>Connect your model</h2>
        <p>Aster supports OpenAI Chat Completions and Anthropic Messages. Your key stays in this machine’s Aster settings.</p>

        <label className="field">
          <span>Base URL</span>
          <input onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" value={baseUrl} />
        </label>
        <label className="field">
          <span>Protocol</span>
          <select
            className="protocol-select"
            onChange={(event) => setProtocol(event.target.value as 'openai-chat' | 'anthropic-messages')}
            value={protocol}
          >
            <option value="openai-chat">OpenAI Chat Completions</option>
            <option value="anthropic-messages">Anthropic Messages</option>
          </select>
        </label>
        <label className="field">
          <span>Model</span>
          <input onChange={(event) => setModel(event.target.value)} placeholder="gpt-4.1-mini" value={model} />
        </label>
        <label className="field">
          <span>API key</span>
          <input
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={settings?.provider.hasKey ? 'Saved — leave blank to keep it' : 'Required'}
            type="password"
            value={apiKey}
          />
          <small>Use a key that supports tool calling.</small>
        </label>

        <section aria-label="Remembered site actions" className="grant-section">
          <h3>Remembered site actions</h3>
          {grants.length === 0 ? (
            <p>No low-risk agent actions are remembered for any site.</p>
          ) : grants.map((grant) => (
            <article key={`${grant.origin}-${grant.action}`}>
              <div>
                <strong>{grant.origin}</strong>
                <span>{grant.action} · {new Date(grant.updatedAt).toLocaleString()}</span>
              </div>
              <button className="ghost" onClick={() => void forget(grant.origin, grant.action)} type="button">
                Forget
              </button>
            </article>
          ))}
        </section>

        {error ? <p style={{ color: 'var(--danger)', marginBottom: 0 }}>{error}</p> : null}

        <div className="dialog-actions">
          <button className="ghost" onClick={() => setSettingsOpen(false)} type="button">Cancel</button>
          <button className="primary" disabled={saving} type="submit">{saving ? 'Saving…' : 'Connect'}</button>
        </div>
      </form>
    </div>
  )
}

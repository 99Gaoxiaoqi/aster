import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ACTIONS, actionLabel, matchActions, type ActionId } from '../../shared/actions'
import { acceleratorText } from '../../shared/accelerator'
import { EMPTY_MENU_CONTEXT, actionsAvailableIn } from '../../shared/context-menu'
import { HISTORY_ROWS, historyRows, worthAsking, type HistoryRow } from './palette-history'
import { matchTabs, tabRowLabel } from './palette-tabs'
import { tabsToClose } from './tab-selection'
import { tabMenuContext } from './context-menu'
import { useShell } from './store'
import { openSkillsPage } from './open-skills-page'
import { openHistoryPage } from './open-history-page'
import { useExitWhenClosed } from './use-exit-presence'
import { readableError } from './surface-error'
import { undoOrReport } from './undo'
import { useLanguage, useTranslate } from './use-i18n'

/**
 * The command palette: one input, one list, four keys.
 *
 * ## Why the runner lives in this file
 *
 * The keyboard layer fires `aster:action` with an id and the renderer decides what that means.
 * That decision needs the same information the palette needs - which tab is active, whether the
 * agent panel is open - and there must be exactly one place where an id becomes an effect. Two
 * copies would drift the day one of them learns about a new action and the other does not, which
 * is the failure this project has paid for repeatedly. So `useActionRunner` is exported from here
 * and mounted once, by `App`; the palette only borrows it for Enter.
 *
 * ## What this file deliberately does not own
 *
 * The action table, the accelerators and the IPC channels all belong to `src/shared/actions.ts`
 * and the main process. Nothing here re-lists an action, spells a key, or names a channel: the
 * palette renders whatever `matchActions` returns and runs whatever id it is handed.
 */

/**
 * What an action acts on, when that is not simply the tab in front.
 *
 * A context menu opened on tab 3 has to close tab 3 without activating it - activating first
 * would make the tab jump into view and then vanish, which is a wrong behaviour and not an
 * implementation detail. Actions that are not about a particular tab ignore this entirely.
 */
export interface ActionTarget {
  tabId?: number
  /** The group a group-menu row was opened on. */
  groupId?: string
}

/**
 * Group-scoped rows belong to an open group's menu: they need a target group to mean anything, and the
 * palette has none. Offering them there would produce a row that does nothing, which is the failure the
 * action table exists to prevent.
 */
const PALETTE_ACTIONS = ACTIONS.filter((action) => action.scope !== 'group')

/**
 * The runner itself, without subscribing to anything.
 *
 * Two surfaces need to *run* an action - the palette and the tab context menu - but only one may
 * listen for the keyboard layer's event. Two subscriptions would run every accelerator twice, so
 * the listener lives in `useActionRunner` and everyone else takes this.
 */
export function useAction(): (id: ActionId, target?: ActionTarget) => void {
  const t = useTranslate()
  return useCallback((id: ActionId, target?: ActionTarget) => {
    const state = useShell.getState()
    const activeId = target?.tabId ?? state.activeId
    const active = state.tabs.find((tab) => tab.id === activeId) ?? null

    const cycle = (delta: number) => {
      if (state.tabs.length === 0) return
      const index = state.tabs.findIndex((tab) => tab.id === state.activeId)
      const next = state.tabs[(index + delta + state.tabs.length) % state.tabs.length]
      if (next) void window.aster.tabs.activate(next.id)
    }

    const ownership = async (kind: 'takeOver' | 'handBack') => {
      if (!active) return
      state.setTabAccess(active.id, { busy: true, error: null })
      try {
        const updated =
          kind === 'takeOver'
            ? await window.aster.tabs.takeOver(active.id)
            : await window.aster.tabs.handBack(active.id)
        state.setTabAccess(updated.id, { ownership: updated.agent ? 'agent' : 'user', busy: false, error: null })
      } catch (error) {
        state.setTabAccess(active.id, { busy: false, error: readableError(error) })
      }
    }

    switch (id) {
      case 'window:minimize':
        void window.aster.window.minimize()
        return
      case 'window:new':
        void window.aster.window.new()
        return
      case 'window:maximize':
        void window.aster.window.maximize()
        return
      case 'window:fullscreen':
        void window.aster.window.fullscreen()
        return
      case 'window:close':
        void window.aster.window.close()
        return
      case 'app:quit':
        // A row chosen with the keyboard or the mouse is a decision, like the menu's Quit; only the
        // Ctrl+Q key itself is held, and that path never reaches this handler.
        void window.aster.window.quit()
        return

      case 'tabs:create':
        void window.aster.tabs.create()
        return
      // The find bar opens from here, but Enter / Shift+Enter / Esc are handled inside it: those
      // only mean anything while its input has focus, and as global accelerators Enter would be
      // taken from the page while Esc already belongs to tabs:stop.
      case 'find:open':
        state.setFindOpen(true)
        return
      case 'tabs:toggleMute':
        // The state lives in main; the menu cannot read it, so the row asks for a toggle and main
        // answers with the tab it changed. The strip redraws from the tab list either way.
        if (!active) return
        void window.aster.tabs.setMuted(active.id, active.muted !== true)
        return
      case 'tabs:newPrivate':
        void window.aster.tabs.createPrivate()
        return
      case 'tabs:close': {
        const targets = tabsToClose(state.selectedTabIds, activeId)
          .map((id) => state.tabs.find((tab) => tab.id === id))
          .filter((tab): tab is NonNullable<typeof tab> => tab !== undefined)
        if (targets.length === 0) return
        for (const tab of targets) state.pushClosedTab(tab)
        for (const tab of targets) void window.aster.tabs.close(tab.id)
        state.setSelection([], null)
        if (targets.length === 1) return
        // One Undo for the whole set: the closed-tab stack is the same one Ctrl+Shift+T walks, and the
        // toast's action takes back exactly the entries this close added, in their original order.
        const restore = async (): Promise<boolean> => {
          const tabs = useShell.getState().popClosedTabs(targets.length)
          try {
            for (const tab of tabs) {
              await window.aster.tabs.create({ url: tab.url, active: tab.id === activeId })
            }
            return true
          } catch {
            // Put them back so a retry still has something to restore. A failed undo that empties the
            // stack turns "try again" into a button that silently does nothing.
            for (const tab of tabs) useShell.getState().pushClosedTab(tab)
            return false
          }
        }
        const run = (): Promise<void> =>
          undoOrReport(restore, () => state.showToast(t('toast.undoFailed'), { label: t('toast.retry'), run }))
        state.showToast(t('toast.tabsClosed', { count: targets.length }), { label: t('toast.undo'), run })
        return
      }
      case 'tabs:closeOthers': {
        // The tabs main closed go onto the same closed-tab stack that `tabs:reopen` walks back, so undo is
        // one mechanism rather than a second one nobody remembers. Pushed oldest-first so reopening brings
        // them back in the order they were closed.
        void window.aster.tabs.closeOthers().then((result) => {
          for (const tab of result.restorable) {
            const known = state.tabs.find((item) => item.url === tab.url)
            state.pushClosedTab(
              known ?? ({ id: -1, title: tab.title, url: tab.url, displayUrl: tab.url, agent: false } as (typeof state.tabs)[number])
            )
          }
        })
        return
      }
      case 'tabs:reopen': {
        const restored = state.popClosedTab()
        if (!restored) return
        void window.aster.tabs.create({ url: restored.url })
        return
      }
      case 'tabs:next':
        cycle(1)
        return
      case 'tabs:previous':
        cycle(-1)
        return
      case 'tabs:activate':
        // Only meaningful from a surface that names a tab: the tab context menu, or a tab row.
        if (target?.tabId !== undefined) void window.aster.tabs.activate(target.tabId)
        return
      case 'tabs:navigate':
        state.focusAddress()
        return
      case 'tabs:back':
        void window.aster.tabs.back(activeId ?? undefined)
        return
      case 'tabs:forward':
        void window.aster.tabs.forward(activeId ?? undefined)
        return
      case 'tabs:reload':
        void window.aster.tabs.reload(activeId ?? undefined)
        return
      case 'tabs:stop':
        void window.aster.tabs.stop(activeId ?? undefined)
        return

      // Pinning and grouping. The rows name a desired state; the tab list redraws from the push that
      // follows. Nothing here computes the new strip - main owns the order, because it also owns the file.
      case 'tabs:pin':
        if (active && !active.agent && active.pinned !== true) void window.aster.tabs.setPinned(active.id, true)
        return
      case 'tabs:unpin':
        if (active && active.pinned === true) void window.aster.tabs.setPinned(active.id, false)
        return
      case 'tabs:moveToGroup':
        if (target?.tabId !== undefined) state.setMoveTabTarget(target.tabId)
        return
      case 'tabs:groupNew':
        state.setGroupEdit({ kind: 'create' })
        return
      case 'groups:rename':
        if (target?.groupId !== undefined) state.setGroupEdit({ kind: 'rename', groupId: target.groupId })
        return
      case 'groups:recolor':
        if (target?.groupId !== undefined) state.setRecolorGroupId(target.groupId)
        return
      case 'groups:dissolve':
        if (target?.groupId !== undefined) void window.aster.groups.remove(target.groupId)
        return

      case 'history:open':
        // Same page, same single tab as the sidebar button: this branch used to build a new tab per press,
        // so the accelerator, the File menu and the toolbar could each pile up their own history page.
        openHistoryPage()
        return

      case 'agent:toggle':
        state.setAgentOpen(!state.agentOpen)
        return
      case 'tabs:split': {
        if (!active) return
        // Toggle: pressing it again returns to one pane. The manager refuses a split onto the
        // active tab, so the only sensible second press is "stop splitting".
        const current = useShell.getState().splitId
        void window.aster.tabs.setSplit(current === null ? active.id : null).then((id) => {
          useShell.getState().setSplitId(id)
        })
        return
      }

      case 'tabs:takeOver':
        // A tab the user already holds has nothing to take over, and handBack() refuses a tab the
        // agent never opened. Silently storing that refusal on a row that draws no error is a click
        // with no visible answer, so an inapplicable key does nothing - the same rule the palette
        // follows by not listing it.
        if (active?.agent) void ownership('takeOver')
        return
      case 'tabs:handBack':
        if (active?.agentOwned === true) void ownership('handBack')
        return

      case 'page:translatePage':
        void window.aster.tabs.translatePage(active?.id)
        return

      case 'page:translateOriginal':
        void window.aster.tabs.translateOriginal(active?.id)
        return

      case 'page:translateSite':
        void window.aster.tabs.translateSite(active?.id)
        return

      case 'page:reader':
        void window.aster.tabs.reader(active?.id)
        return

      case 'page:translateSelection':
        // Handled in main: the selection never crosses the bridge, and neither does the result -
        // it opens as its own tab.
        return

      case 'page:print':
      case 'page:viewSource':
      case 'page:devTools': {
        const command = id === 'page:print' ? 'print' : id === 'page:viewSource' ? 'viewSource' : 'devTools'
        void window.aster.page.command(command)
        return
      }

      case 'bookmarks:add': {
        if (!active) return
        // Title as well as address: a list of URLs is not a bookmarks list, it is a log.
        // `url`, not `displayUrl`: the two are identical today because the only assignment copies
        // one to the other, but displayUrl exists to be reformatted for the address bar. Storing it
        // would mean a future truncation quietly changes what bookmarks contain.
        // No fallback for an empty title either - the store substitutes the url, and a second copy of
        // that rule here is a second thing to keep in step.
        void window.aster.bookmarks.add(active.url, active.title)
        return
      }
      case 'activity:open':
        void window.aster.activity.open()
        return

      case 'downloads:open':
        void window.aster.downloads.open()
        return

      case 'bookmarks:open':
        void window.aster.bookmarks.open()
        return

      case 'zoom:in':
        void window.aster.zoom.step(1)
        return
      case 'zoom:out':
        void window.aster.zoom.step(-1)
        return
      case 'zoom:reset':
        void window.aster.zoom.reset()
        return

      case 'palette:open':
        // Opens, always - it never toggles. A toggle makes the accelerator's effect depend on how many
        // times it has been pressed: press it twice and the palette is gone, with nothing on screen
        // explaining why. That also makes the key impossible to verify by pressing it - the same
        // keystroke produces two different results and neither is wrong. Escape closes the palette.
        state.setPaletteOpen(true)
        return
      case 'settings:open':
        state.setSettingsOpen(true)
        return
      case 'skills:open':
        // The page, not its settings pane: the pane now only holds what is scheduled.
        openSkillsPage()
        return
      case 'skills:record':
        // The recorder lives in main; its panel is where a recording is stopped and named, so the
        // panel is opened with it. Starting from the menu and then hunting for the stop button in a
        // closed panel is the shape of a feature that looks broken.
        state.setAgentOpen(true)
        void window.aster.skill.toggle().catch((error: unknown) => state.showToast(readableError(error)))
        return
    }
  }, [t])
}

/**
 * The runner plus the one subscription that turns an accelerator pressed in main into an effect
 * here. Mounted exactly once, by `App`.
 */
export function useActionRunner(): (id: ActionId, target?: ActionTarget) => void {
  const run = useAction()
  useEffect(() => window.aster.actions.onInvoke((id) => run(id)), [run])
  return run
}

export function CommandPalette({ onRun }: { onRun: (id: ActionId) => void }) {
  const t = useTranslate()
  const language = useLanguage()
  const open = useShell((state) => state.paletteOpen)
  const setPaletteOpen = useShell((state) => state.setPaletteOpen)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  // Whatever had focus before the palette opened gets it back when it closes. Without this,
  // dismissing the palette drops focus to the body and the next Tab starts from the top of the
  // window instead of from where the user was.
  const restoreFocusTo = useRef<HTMLElement | null>(null)

  const tabs = useShell((state) => state.tabs)
  const activeId = useShell((state) => state.activeId)
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null
  /**
   * Only what can fire on the page in front. The palette is a list of things to do now, so "hand back"
   * on a tab the agent never opened, or "stop" on a page that is not loading, is a row that can only
   * fail. The rule is the one the context menus already use; nothing is restated here.
   */
  const actions = useMemo(() => {
    const context = activeTab === null ? EMPTY_MENU_CONTEXT : { ...tabMenuContext(activeTab), isActive: true }
    return matchActions(query, actionsAvailableIn(PALETTE_ACTIONS, context))
  }, [query, activeTab])
  // Tabs first: someone who typed half a page title wants that tab, not the action whose name
  // happens to contain the same letters.
  const tabHits = useMemo(() => matchTabs(query, tabs), [query, tabs])

  // History is asked for a beat after typing stops, and only once the query can mean something. `suggest()`
  // costs about 10ms against a full log; per keystroke that is a visible stall, and for one character it is
  // ten milliseconds spent on a list nobody can use.
  const [historyHits, setHistoryHits] = useState<HistoryRow[]>([])
  useEffect(() => {
    if (!open || !worthAsking(query)) {
      setHistoryHits([])
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.aster.history
        .suggest({ query, limit: HISTORY_ROWS })
        .then((visits) => {
          if (!cancelled) setHistoryHits(historyRows(visits, t))
        })
        .catch(() => {
          // A history that cannot be read is not a reason to break the palette: the commands and tabs are
          // still there, and an error row here would push them off the list.
          if (!cancelled) setHistoryHits([])
        })
    }, 100)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, query])

  const recallRow = useMemo(
    () =>
      worthAsking(query)
        ? {
            kind: 'recall' as const,
            id: 'recall',
            label: t('palette.recall', { query: query.trim() }),
            detail: t('palette.recallDetail')
          }
        : null,
    [query, t]
  )

  const results = useMemo(
    () => [
      ...tabHits.map((tab) => ({ kind: 'tab' as const, id: `tab-${tab.id}`, tab })),
      ...historyHits.map((row) => ({ kind: 'history' as const, id: row.id, row })),
      ...(recallRow === null ? [] : [recallRow]),
      ...actions.map((action) => ({ kind: 'action' as const, id: action.id, action }))
    ],
    [tabHits, historyHits, recallRow, actions]
  )

  // Opening resets the query, so the palette never reopens showing last time's search - which
  // reads as "my typing is still there" when it is not.
  useEffect(() => {
    if (!open) return
    restoreFocusTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery('')
    setCursor(0)
    inputRef.current?.focus()
    return () => restoreFocusTo.current?.focus()
  }, [open])

  // Keep the highlighted row visible when the list is longer than the panel.
  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]')
    active?.scrollIntoView({ block: 'nearest' })
  }, [cursor, results.length])

  // Escape, the scrim and a chosen row are the three ways out. Each clears the owner flag first so
  // the native page returns immediately, then keeps the scrim and panel for their shared fade.
  const palette = useExitWhenClosed<HTMLDivElement>(open, () => setPaletteOpen(false), 120)
  const close = (): void => {
    setPaletteOpen(false)
    palette.requestExit()
  }

  if (!palette.mounted) return null

  const choose = (row: (typeof results)[number] | undefined) => {
    // Native Enter/Space on a focused row bypasses the input's keydown guard; leaving owns both.
    if (row === undefined || palette.leaving) return
    close()
    if (row.kind === 'tab') {
      void window.aster.tabs.activate(row.tab.id)
      return
    }
    if (row.kind === 'history') {
      // The active tab, not a new one: the palette is how people get to a page, and a search that leaves
      // seven tabs behind is a search people stop using.
      void window.aster.tabs.navigate(undefined, row.row.url)
      return
    }
    if (row.kind === 'recall') {
      // Its own tab, so the model's few seconds block nothing: this palette is already closed, and a
      // later new tab is an ordinary new tab.
      void window.aster.tabs.create({ url: `aster://recall?q=${encodeURIComponent(query.trim())}` })
      return
    }
    onRun(row.action.id)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // Already leaving: the fade owes no more answers, and a repeated Enter would re-run a command.
    if (palette.leaving) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setCursor((index) => (results.length ? (index + 1) % results.length : 0))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setCursor((index) => (results.length ? (index - 1 + results.length) % results.length : 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      choose(results[cursor])
      return
    }
    if (event.key === 'Escape') {
      // Held here rather than allowed to bubble: `tabs:stop` is bound to Escape, and an Escape
      // that closes the palette must not also stop the page from loading.
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  return (
    <div
      className={`palette-scrim${palette.leaving ? ' leaving' : ''}`}
      onAnimationEnd={palette.onAnimationEnd}
      onMouseDown={close}
    >
      <div
        aria-label={t('palette.label')}
        aria-modal="true"
        className={`palette${palette.leaving ? ' leaving' : ''}`} inert={palette.leaving || undefined}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <input
          aria-activedescendant={results[cursor] ? `palette-option-${results[cursor].id}` : undefined}
          aria-autocomplete="list"
          aria-controls="palette-results"
          className="palette-input"
          onChange={(event) => {
            setQuery(event.target.value)
            setCursor(0)
          }}
          onKeyDown={onKeyDown}
          placeholder={t('palette.placeholder')}
          ref={inputRef}
          role="combobox"
          spellCheck={false}
          value={query}
        />

        <ul className="palette-list" id="palette-results" ref={listRef} role="listbox">
          {results.map((row, index) => (
            <li
              aria-selected={index === cursor}
              className="palette-row"
              data-active={index === cursor}
              id={`palette-option-${row.id}`}
              key={row.id}
              onMouseEnter={() => setCursor(index)}
              onMouseDown={(event) => {
                event.preventDefault()
                choose(row)
              }}
              role="option"
            >
              {row.kind === 'tab' ? (
                <>
                  <span className="palette-label">{tabRowLabel(row.tab, t).title}</span>
                  <span className="palette-detail">{tabRowLabel(row.tab, t).detail}</span>
                </>
              ) : row.kind === 'history' ? (
                <>
                  <span className="palette-label">{row.row.label}</span>
                  <span className="palette-detail">{row.row.detail}</span>
                </>
              ) : row.kind === 'recall' ? (
                <>
                  <span className="palette-label">{row.label}</span>
                  <span className="palette-detail">{row.detail}</span>
                </>
              ) : (
                <>
                  <span className="palette-label">{actionLabel(row.action, language)}</span>
                  {row.action.accelerator ? (
                    <kbd className="palette-key">{acceleratorText(row.action.accelerator)}</kbd>
                  ) : null}
                </>
              )}
            </li>
          ))}
          {results.length === 0 ? <li className="palette-empty">{t('palette.empty')}</li> : null}
        </ul>
      </div>
    </div>
  )
}

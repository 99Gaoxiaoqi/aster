import { useEffect, useLayoutEffect, useRef } from 'react'
import { AgentPanel } from './agent-panel'
import { Sidebar, Topbar } from './chrome'
import { CommandPalette, useActionRunner } from './command-palette'
import { useExitWhenClosed } from './use-exit-presence'
import { FindBar } from './find-bar'
import { SettingsPage } from './settings'
import { SkillsPage } from './skills-page'
import { FirstRunWizard } from './first-run'
import { CpuBanner } from './cpu-banner'
import { MediaToolsBanner } from './media-tools-banner'
import { SessionMigrationBanner } from './session-migration-banner'
import { PageHangPrompt } from './page-hang-prompt'
import { CrashPage } from './crash-page'
import { ExtensionInstallPrompt } from './extension-install-prompt'
import { AuthPromptDialog } from './auth-prompt'
import { applyAppearance, watchSystemTheme } from './apply-appearance'
import { setLanguageSetting, useTranslate } from './use-i18n'
import { MODAL_FLAGS, useShell } from './store'
import { Toast } from './toast'
import { undoOrReport } from './undo'
import { DisabledReasonLayer } from './disabled-reason'
import { QuitWarning } from './quit-warning'
import { ellipsizeMiddle } from '../../shared/text-ellipsis'
import { whenScreenPainted } from './screen-ready'

/** A download's name in a toast: long enough to recognise the file, short enough for one line of the sidebar. */
const TOAST_NAME_CHARS = 44

/**
 * Applies the stored theme and font scale at startup, and keeps following the system while it runs.
 *
 * The settings dialog applies a change the moment it is made, but that only helps someone who opens
 * it. A stored scale has to be in force before any dialog is touched, or the app comes up at the
 * wrong size and corrects itself the first time the user visits settings - which reads as a bug.
 *
 * The system listener is the half that cannot be done by applying once: with `theme: 'system'`, the OS
 * can flip at 9pm and the window must flip with it. Each change re-reads the stored values rather than
 * closing over the startup ones, because the settings dialog can change the theme while this listener
 * lives; a captured copy would repaint the window with the theme the app had two hours ago. The read
 * is one file and happens only when the OS changes, not per frame.
 *
 * Mounted once, at the root. A null answer means the main process has not built its store yet; that
 * is the normal state for the first frames, not an error worth surfacing.
 */
function useApplyAppearance(): void {
  useEffect(() => {
    let cancelled = false
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const readAndApply = async (): Promise<void> => {
      try {
        const stored = await window.aster.settings.read()
        if (cancelled || stored === null) return
        applyAppearance(stored, document.documentElement, media.matches)
      } catch {
        // The defaults are on screen already; an unreadable store is not a reason to paint nothing.
      }
    }
    void readAndApply()
    const stop = watchSystemTheme(media, () => void readAndApply())
    return () => {
      cancelled = true
      stop()
    }
  }, [])
}

/**
 * Own the one page-hide initiator and the painted-frame gate that opens it.
 *
 * The native view must stay visible until a page-replacing surface is opaque, then hide without
 * another React commit in between. The layout effect arms a double-rAF gate (plus a 100ms timer
 * fallback) and the gate calls the IPC directly. Closing is different: it applies `false` in the
 * same commit, before the shell's exit animation. Nothing outside this hook calls setPageHidden.
 */
function usePageHidden(screenOpen: boolean, immediateHidden: boolean): void {
  const applied = useRef<boolean | null>(null)
  useLayoutEffect(() => {
    const apply = (hidden: boolean): void => {
      if (applied.current === hidden) return
      applied.current = hidden
      void window.aster.layout.setPageHidden(hidden)
    }
    if (!screenOpen) {
      apply(immediateHidden)
      return
    }
    if (immediateHidden) {
      apply(true)
      return
    }
    return whenScreenPainted(
      {
        requestAnimationFrame: (callback) => window.requestAnimationFrame(callback),
        cancelAnimationFrame: (handle) => window.cancelAnimationFrame(handle),
        setTimeout: (callback, delay) => window.setTimeout(callback, delay),
        clearTimeout: (handle) => window.clearTimeout(handle)
      },
      () => apply(true)
    )
  }, [screenOpen, immediateHidden])
}

export default function App() {
  useApplyAppearance()
  const t = useTranslate()

  const pageRef = useRef<HTMLDivElement>(null)
  const setTabs = useShell((state) => state.setTabs)
  const setAgent = useShell((state) => state.setAgent)
  const setAgentMessage = useShell((state) => state.setAgentMessage)
  const setSettings = useShell((state) => state.setSettings)
  const setChats = useShell((state) => state.setChats)
  const setPermission = useShell((state) => state.setPermission)
  const setPresence = useShell((state) => state.setPresence)
  const setMaximized = useShell((state) => state.setMaximized)
  const agentOpen = useShell((state) => state.agentOpen)
  const setAgentOpen = useShell((state) => state.setAgentOpen)
  const windowKind = useShell((state) => state.windowKind)
  const setWindowKind = useShell((state) => state.setWindowKind)
  const activeId = useShell((state) => state.activeId)
  const tabs = useShell((state) => state.tabs)
  // A tab may name a page the shell draws instead of a document (`shared/pages.ts`). Main keeps that tab's
  // view out of the window; the page is rendered here, inside the rectangle the view would have had, so it
  // lines up with every other page to the pixel.
  const shellPage = tabs.find((tab) => tab.id === activeId)?.shellPage ?? null
  const activeTab = tabs.find((tab) => tab.id === activeId)
  const crashed = shellPage === null && activeTab?.crashed === true
  // The panel is a dock, not a modal, and the toggle, the palette and `agentShow` all drop
  // `agentOpen`; the hook keeps the dock for its 180ms push-out whichever of them closed it.
  const agentPanel = useExitWhenClosed<HTMLElement>(
    agentOpen && windowKind !== 'private',
    () => setAgentOpen(false),
    180
  )
  // Derived from the list rather than written out: declaring a flag in the store is one added line,
  // while adding it to a hand-written expression is a line someone has to remember to edit, and
  // providerOpen was forgotten exactly that way - the dialog opened behind the page for a release.
  // The page is a native WebContentsView above the DOM, so a modal it does not know about is
  // invisible while the store says it is open.
  const modalOpen = useShell((state) => MODAL_FLAGS.some((flag) => state[flag]))
  // Settings and the command palette replace the native page rather than floating over it. Their
  // surfaces are mounted first; the page view is hidden only after `useScreenReady` has given the
  // surface a painted frame. Other modals and the address bar's covering layers keep the immediate
  // hide they already had.
  const screenOpen = useShell((state) => state.settingsOpen || state.paletteOpen)
  /**
   * Overlays that are not store flags: the address bar's suggestion list and its offer card. They used
   * to be invisible for exactly the reason `providerOpen` was - a box in the page's rectangle is under
   * the native view - and the fix cannot be a flag list, because the state is local to `chrome.tsx`.
   */
  const coveringPage = useShell((state) => state.coveringPage > 0)
  const immediateHidden = coveringPage || (modalOpen && !screenOpen)
  usePageHidden(screenOpen || crashed, immediateHidden || crashed)
  // Written out rather than derived from a shared list: the gate in tests/modal-layering.test.ts
  // decides by finding these names in this expression. A list-based form would be tidier and reads
  // as "no modals here" to that check, so it is reverted until the gate reads collections too.
  // Mounted once: this subscription is what turns an accelerator pressed in main into an effect
  // here. Two mounts would run every action twice, so it lives at the root and is passed down.
  const runAction = useActionRunner()

  useEffect(() => {
    let mounted = true
    void Promise.all([
      window.aster.tabs.list(),
      // A failed group read must not hide the tabs: an empty list draws them all as ungrouped, which is
      // wrong but usable, while a rejected pair would leave the sidebar blank.
      window.aster.groups.list().catch(() => [])
    ]).then(([tabs, groups]) => {
      if (!mounted) return
      const activeAgentTab = tabs.findLast((tab) => tab.agent)
      const active = tabs.find((tab) => !tab.agent) ?? tabs.at(-1)
      setTabs(tabs, active?.id ?? null, groups)
      if (activeAgentTab) void window.aster.tabs.activate(activeAgentTab.id)
    })
    void window.aster.agent.state().then(setAgent).catch(() => undefined)
    void window.aster.agent.presence().then((snapshot) => setPresence(snapshot.seq, snapshot.tabs)).catch(() => undefined)
    void window.aster.agent.runTabs().then((offer) => useShell.getState().setRunTabs(offer)).catch(() => undefined)
    void window.aster.settings.get().then((publicSettings) => {
      setSettings(publicSettings)
      // The language lives on the public settings, not on the appearance patch: it is not a behaviour switch,
      // it is the language of every string on screen. Applied here so it is in force before the first dialog,
      // for the same reason the theme is.
      setLanguageSetting(publicSettings.language ?? 'system')
    }).catch(() => undefined)
    void window.aster.agent.chats().then(setChats).catch(() => undefined)
    void window.aster.skills.suggestions().then((view) => useShell.getState().setSuggestions(view)).catch(() => undefined)
    void window.aster.permission.list().catch(() => undefined)
    void window.aster.window.isMaximized().then(setMaximized).catch(() => undefined)
    // Read once: the kind never changes, and the answer decides whether the agent surface exists here.
    void window.aster.window.kind().then(setWindowKind).catch(() => undefined)

    const unsubscribe = window.aster.onEvent((event) => {
      if (event.type === 'tabs') setTabs(event.tabs, event.activeId, event.groups)
      else if (event.type === 'agent') setAgent(event.state)
      else if (event.type === 'agentMessage') setAgentMessage(event)
      else if (event.type === 'agentShow') useShell.getState().setAgentOpen(true)
      else if (event.type === 'runTabs') useShell.getState().setRunTabs(event.offer)
      else if (event.type === 'permission') {
        setPermission(event.card)
        // The card only exists inside the agent dock, and the dock is not opened by anything else at this
        // moment: a card arriving while it is closed left the agent waiting with nothing on screen. The
        // card is the agent asking this person a question, so it is the dock's reason to be open - and it
        // touches no tab row, which keeps "which tab is waiting" honest when the card names no tab.
        if (event.card) useShell.getState().setAgentOpen(true)
      }
      else if (event.type === 'window') setMaximized(event.maximized)
      else if (event.type === 'quit') useShell.getState().setQuitWarning(event.warning)
      else if (event.type === 'presence') setPresence(event.seq, event.tabs)
      else if (event.type === 'suggestions') useShell.getState().setSuggestions(event.state)
      else if (event.type === 'market') useShell.getState().setMarket(event.view)
      else if (event.type === 'settings') {
        setSettings(event.settings)
        setLanguageSetting(event.settings.language ?? 'system')
        // A settings write this window did not make itself (an imported backup, an undo, another
        // window's write) still has to repaint theme and scale without waiting for a settings reopen.
        applyAppearance(event.settings.appearance, document.documentElement, window.matchMedia('(prefers-color-scheme: dark)').matches)
      }
      else if (event.type === 'ux') {
        // A generated page (bookmarks, downloads, activity) cannot show a toast: it has no bridge.
        // Main says what it did and the shell says it in the interface language, with the same undo
        // slot every other transient notice uses.
        const shell = useShell.getState()
        const undo = { label: t('toast.undo') }
        /** One failure policy: report in a fresh toast whose Retry runs the same attempt. */
        const attemptUndo = (work: () => Promise<boolean>): (() => Promise<void>) => {
          const run = (): Promise<void> =>
            undoOrReport(work, () => shell.showToast(t('toast.undoFailed'), { label: t('toast.retry'), run }))
          return run
        }
        if (event.notice.kind === 'bookmark-added') {
          // Saving is confirmed under the address bar, not in the sidebar: the star is on that row,
          // and Ctrl+D has no other visible answer.
          shell.showStarNotice('saved', event.notice.url, event.notice.title)
        } else if (event.notice.kind === 'bookmark-removed') {
          const notice = event.notice
          const run = attemptUndo(async () => {
            const restored = await window.aster.bookmarks.restore(
              { url: notice.url, title: notice.title, addedAt: notice.addedAt },
              notice.index
            )
            return restored !== null
          })
          shell.showToast(t('toast.bookmarkRemoved', { title: notice.title }), { ...undo, run })
        } else if (event.notice.kind === 'downloads-cleared') {
          const run = attemptUndo(() => window.aster.data.undoClear('downloads'))
          shell.showToast(t('toast.downloadsCleared', { count: event.notice.count }), { ...undo, run })
        } else if (event.notice.kind === 'download-done') {
          // The name is the server's and can be a hash; the extension is what tells a person whether
          // they can open it, so the shortened form keeps both ends.
          shell.showToast(t('toast.downloadDone', { name: ellipsizeMiddle(event.notice.name, TOAST_NAME_CHARS) }))
        } else {
          const run = attemptUndo(() => window.aster.data.undoClear('activity'))
          shell.showToast(t('toast.activityCleared', { count: event.notice.count }), { ...undo, run })
        }
      }
    })

    return () => {
      mounted = false
      unsubscribe()
    }
  }, [setAgent, setAgentMessage, setChats, setMaximized, setPermission, setPresence, setSettings, setTabs, t])

  useEffect(() => {
    const element = pageRef.current
    if (!element) return

    const sendBounds = () => {
      const bounds = element.getBoundingClientRect()
      void window.aster.layout.setContentBounds({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height
      })
    }

    const observer = new ResizeObserver(sendBounds)
    observer.observe(element)
    sendBounds()
    return () => observer.disconnect()
  }, [agentOpen, activeId])

  return (
    <div className="shell">
      <Topbar />
      <main className="workspace">
        <Sidebar />
        <section aria-label={t('chrome.pageContent')} className="page-wrap">
          {/* Above the page on purpose: the page is a native view above the DOM, so a bar layered
            over it would be invisible. Here the page yields the row instead. */}
        <CpuBanner />
        {/* Same shelf as the CPU line, and for the same reason: the page is a native view, so a bar drawn
            inside it would be under the thing it is talking about. */}
        <MediaToolsBanner />
        <SessionMigrationBanner />
        <PageHangPrompt />
        <FindBar />
        <div className="page" ref={pageRef}>
          {shellPage === 'skills' ? <SkillsPage onRecord={() => runAction('skills:record')} /> : null}
          {crashed && activeTab !== undefined ? (
            <CrashPage
              onReload={() => {
                void window.aster.tabs.navigate(activeTab.id, activeTab.url || 'about:blank')
              }}
            />
          ) : null}
        </div>
        </section>
        {agentPanel.mounted && windowKind !== 'private' ? (
          <AgentPanel leaving={agentPanel.leaving} onAnimationEnd={agentPanel.onAnimationEnd} />
        ) : null}
      </main>
      {/* Above the settings dialog: on a first run nothing else is open anyway, and the wizard is the one
        thing that should be. */}
      <FirstRunWizard />
      <ExtensionInstallPrompt />
      <AuthPromptDialog />
      <SettingsPage />
      <CommandPalette onRun={runAction} />
      <Toast />
      <QuitWarning />
      <DisabledReasonLayer />
    </div>
  )
}

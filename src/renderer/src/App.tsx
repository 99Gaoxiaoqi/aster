import { useEffect, useRef } from 'react'
import { AgentPanel } from './agent-panel'
import { SettingsDialog, Sidebar, Topbar } from './chrome'
import { CommandPalette, useActionRunner } from './command-palette'
import { AppearanceSettingsView } from './settings'
import { applyAppearance } from './apply-appearance'
import { useShell } from './store'

/**
 * Applies the stored theme and font scale at startup.
 *
 * The settings dialog applies a change the moment it is made, but that only helps someone who opens
 * it. A stored scale has to be in force before any dialog is touched, or the app comes up at the
 * wrong size and corrects itself the first time the user visits settings - which reads as a bug.
 *
 * Mounted once, at the root. A null answer means the main process has not built its store yet; that
 * is the normal state for the first frames, not an error worth surfacing.
 */
function useApplyAppearance(): void {
  useEffect(() => {
    let cancelled = false
    void window.aster.settings
      .read()
      .then((stored) => {
        if (cancelled || stored === null) return
        applyAppearance(stored, document.documentElement)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
}

export default function App() {
  useApplyAppearance()

  const pageRef = useRef<HTMLDivElement>(null)
  const setTabs = useShell((state) => state.setTabs)
  const setAgent = useShell((state) => state.setAgent)
  const setSettings = useShell((state) => state.setSettings)
  const setChats = useShell((state) => state.setChats)
  const setPermission = useShell((state) => state.setPermission)
  const setMaximized = useShell((state) => state.setMaximized)
  const agentOpen = useShell((state) => state.agentOpen)
  // Every DOM overlay that covers the page has to be named here. The page is a native
  // WebContentsView drawn above the DOM, so an overlay it does not know about opens *behind* the
  // page - visible to the store, invisible to the user, and green in every test that only checks
  // the flag. providerOpen was added without this line and had exactly that bug.
  //
  // Written as a literal list of flags rather than a loop over a shared array because the gate in
  // tests/modal-layering.test.ts reads this expression textually: a shared array would be tidier and
  // would make the gate read "no flags here". Reverted for that reason - if the gate learns to read
  // MODAL_FLAGS, this becomes a one-line change again.
  const paletteOpen = useShell((state) => state.paletteOpen)
  const settingsOpen = useShell((state) => state.settingsOpen)
  const providerOpen = useShell((state) => state.providerOpen)
  const modalOpen = paletteOpen || settingsOpen || providerOpen
  const activeId = useShell((state) => state.activeId)
  // Mounted once: this subscription is what turns an accelerator pressed in main into an effect
  // here. Two mounts would run every action twice, so it lives at the root and is passed down.
  const runAction = useActionRunner()

  useEffect(() => {
    let mounted = true
    void window.aster.tabs.list().then((tabs) => {
      if (!mounted) return
      const activeAgentTab = tabs.findLast((tab) => tab.agent)
      const active = tabs.find((tab) => !tab.agent) ?? tabs.at(-1)
      setTabs(tabs, active?.id ?? null)
      if (activeAgentTab) void window.aster.tabs.activate(activeAgentTab.id)
    })
    void window.aster.agent.state().then(setAgent).catch(() => undefined)
    void window.aster.settings.get().then(setSettings).catch(() => undefined)
    void window.aster.agent.chats().then(setChats).catch(() => undefined)
    void window.aster.permission.list().catch(() => undefined)
    void window.aster.window.isMaximized().then(setMaximized).catch(() => undefined)

    const unsubscribe = window.aster.onEvent((event) => {
      if (event.type === 'tabs') setTabs(event.tabs, event.activeId)
      else if (event.type === 'agent') setAgent(event.state)
      else if (event.type === 'permission') setPermission(event.card)
      else if (event.type === 'window') setMaximized(event.maximized)
    })

    return () => {
      mounted = false
      unsubscribe()
    }
  }, [setAgent, setChats, setMaximized, setPermission, setSettings, setTabs])

  /**
   * A tab is a native `WebContentsView`, which paints above the window's DOM. A modal drawn over
   * the page's rectangle is therefore invisible - it opens, and the page is on top of it. Hiding
   * the view while a modal is open is what makes the palette and the settings surface appear at
   * all; a modal already means the page cannot be used, so nothing is taken away that the scrim
   * was not already claiming.
   */
  useEffect(() => {
    void window.aster.layout.setPageHidden(modalOpen)
  }, [modalOpen])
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
        <section aria-label="Browser content" className="page-wrap">
          <div className="page" ref={pageRef} />
        </section>
        {agentOpen ? <AgentPanel /> : null}
      </main>
      <SettingsDialog />
      <AppearanceSettingsView />
      <CommandPalette onRun={runAction} />
    </div>
  )
}

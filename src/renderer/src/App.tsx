import { useEffect, useRef } from 'react'
import { AgentPanel } from './agent-panel'
import { SettingsDialog, Sidebar, Topbar } from './chrome'
import { useShell } from './store'

export default function App() {
  const pageRef = useRef<HTMLDivElement>(null)
  const setTabs = useShell((state) => state.setTabs)
  const setAgent = useShell((state) => state.setAgent)
  const setSettings = useShell((state) => state.setSettings)
  const setChats = useShell((state) => state.setChats)
  const setPermission = useShell((state) => state.setPermission)
  const setMaximized = useShell((state) => state.setMaximized)
  const agentOpen = useShell((state) => state.agentOpen)
  const activeId = useShell((state) => state.activeId)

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
    </div>
  )
}

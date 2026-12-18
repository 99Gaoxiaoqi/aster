/**
 * The one page a Little Window shows, and the two things it can do.
 *
 * The page itself is a native view drawn above this document, so this file is only the header and the
 * rectangle the view is given. Its bounds are sent from the element the page sits in, exactly as the
 * shell does it; without that the view has no position and the window looks empty.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { TabInfo } from '../../shared/types'
import { setLanguageSetting, useTranslate } from './use-i18n'
import { AuthPromptDialog } from './auth-prompt'
import './styles.css'

function LittleWindow(): React.ReactElement {
  const t = useTranslate()
  const pageRef = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<TabInfo | null>(null)

  useEffect(() => {
    let mounted = true
    void window.aster.tabs
      .list()
      .then((tabs) => {
        if (!mounted) return
        setTab(tabs[0] ?? null)
        if (tabs[0] !== undefined) void window.aster.tabs.activate(tabs[0].id)
      })
      .catch(() => undefined)
    // The header is drawn in the chosen language, the same one the shell draws in. Without this the page
    // keeps the module's default and a reader who chose one language reads another here - the
    // half-translated shape this window's copy was already exposed to.
    void window.aster.settings
      .get()
      .then((settings) => {
        if (mounted) setLanguageSetting(settings.language ?? 'system')
      })
      .catch(() => undefined)
    const unsubscribe = window.aster.onEvent((event) => {
      if (event.type === 'settings') {
        setLanguageSetting(event.settings.language ?? 'system')
        return
      }
      if (event.type !== 'tabs') return
      setTab(event.tabs[0] ?? null)
    })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    const element = pageRef.current
    if (element === null) return
    const sendBounds = (): void => {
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
  }, [tab])

  const openInAster = useCallback((): void => {
    void window.aster.little.moveToAster()
  }, [])
  const onAuthOpenChange = useCallback((open: boolean): void => {
    void window.aster.layout.setPageHidden(open)
  }, [])

  return (
    <div className="little">
      <header className="little-header">
        <span className="little-title" title={tab?.url ?? ''}>
          {tab?.title || tab?.displayUrl || t('little.newPage')}
        </span>
        <div className="little-actions">
          <button className="little-action" onClick={openInAster} type="button">
            {t('little.openInAster')}
          </button>
          <button
            className="little-close"
            aria-label={t('little.close')}
            onClick={() => void window.aster.window.close()}
            type="button"
          >
            ×
          </button>
        </div>
      </header>
      <div className="little-page" ref={pageRef} />
      <AuthPromptDialog onOpenChange={onAuthOpenChange} />
    </div>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Little Window root is missing.')
createRoot(root).render(<LittleWindow />)

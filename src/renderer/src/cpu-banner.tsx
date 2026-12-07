/**
 * The line that says "this tab is eating the processor", drawn at the top of the page area.
 *
 * It reads the shell event stream rather than polling: main already watches and only speaks when an episode starts
 * or ends, so the component's job is to keep a list, not to measure anything. The arithmetic lives in `cpu-alert.ts`
 * with its own tests; this file is the subscription and the pixels.
 *
 * Only existing tokens are used, and the surface is a single line - the layout of the page area belongs to another
 * lane, and a banner that changes the geometry of that area would be a layout change wearing a feature's clothes.
 */
import { useEffect, useState, type ReactElement } from 'react'

import { applyCpuPayload, cpuBannerText, cpuPayloadOf, pruneCpuAlerts, type CpuAlert } from './cpu-alert'
import { useShell } from './store'
import { useTranslate } from './use-i18n'

export const CpuBanner = (): ReactElement | null => {
  const t = useTranslate()
  const tabs = useShell((state) => state.tabs)
  const [alerts, setAlerts] = useState<CpuAlert[]>([])

  useEffect(() => {
    // Starting the watch is the banner's job, not the app's: this component is the only consumer of the
    // alarm stream, and a watch started anywhere else would spend the interval for a surface that may
    // never be shown. main's handler replaces any previous interval, so a remount cannot stack watches.
    // Fired and let go - the watch runs in main for the window's lifetime; there is nothing to await.
    void window.aster.life.watchCpu().catch(() => undefined)
    // `label` is resolved at the moment the alarm arrives, from the tab list as it is then: resolving it later would
    // name the page the tab navigated to, which is not the page that was hot.
    const unsubscribe = window.aster.onEvent((event) => {
      const payload = cpuPayloadOf(event)
      if (payload === undefined) return
      setAlerts((current) =>
        applyCpuPayload(current, payload, (id) => {
          const tab = tabs.find((candidate) => String(candidate.id) === id)
          if (tab === undefined) return undefined
          const title = tab.title.trim()
          if (title !== '') return title
          try {
            return new URL(tab.displayUrl).host
          } catch {
            return tab.displayUrl
          }
        })
      )
    })
    return unsubscribe
  }, [tabs])

  // A closed tab must take its notice with it: the person cannot act on a banner about a tab that is gone.
  useEffect(() => {
    setAlerts((current) => pruneCpuAlerts(current, (id) => tabs.some((tab) => String(tab.id) === id)))
  }, [tabs])

  const text = cpuBannerText(alerts)
  if (text === '') return null

  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        fontSize: 'calc(12px * var(--font-scale))',
        color: 'var(--ink)',
        background: 'var(--surface)',
        borderBottom: '1px solid var(--separator)'
      }}
    >
      <span>{t('cpu.banner', { label: text })}</span>
      <button
        type="button"
        onClick={() => setAlerts([])}
        style={{ marginLeft: 'auto', padding: '4px 8px', borderRadius: 'var(--radius-sm)', fontSize: 'calc(12px * var(--font-scale))', color: 'var(--ink-muted)', background: 'none', border: 'none', cursor: 'pointer' }}
      >
        {t('cpu.dismiss')}
      </button>
    </div>
  )
}

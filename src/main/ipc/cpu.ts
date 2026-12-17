/**
 * The CPU-watch IPC family: start watching for a page that eats CPU, and report only what changed.
 *
 * Owns: `aster:cpu:watch`, the interval handle and the per-tab state that decides "still alarming" from
 * "newly alarming". Both used to be locals of `registerIpc()`; nothing outside this file read them.
 *
 * Why these four fields come through the door:
 *   browser    a module-level `let`: the watch samples whatever manager is current when the tick fires
 *   windows    the registry, for `regular()` - the only windows whose tabs are sampled
 *   app        `getAppMetrics()`, the process numbers
 *   broadcast  the root's "send to every window" - the report is app-wide, not to the caller
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { DEFAULT_CPU_THRESHOLDS, emptyCpuState, evaluateCpu, type CpuSample, type CpuState, type CpuThresholds } from '../cpu-monitor'
import type { BrowserManager } from '../browser-manager'

/** The slice of the root's `WindowContext` the sampler reads. */
interface WindowSlice {
  browser: BrowserManager
}

export interface CpuIpcDeps {
  /** The current manager, read per tick. */
  browser: () => BrowserManager | null
  /** The registry: only regular windows are sampled. */
  windows: { regular(): Array<{ value: WindowSlice }> }
  /** Electron's `app`, for `getAppMetrics()`. */
  app: Pick<Electron.App, 'getAppMetrics'>
  /** Sends an event to every window. */
  broadcast: (event: unknown) => void
}

export function registerCpuIpc(deps: CpuIpcDeps): void {
let cpuState: CpuState = emptyCpuState
let cpuWatch: NodeJS.Timeout | null = null

handleIpc('aster:cpu:watch', ['shell'], (_event, thresholds?: Partial<CpuThresholds>) => {
  const merged: CpuThresholds = { ...DEFAULT_CPU_THRESHOLDS, ...(thresholds ?? {}) }
  cpuWatch?.close()
  cpuWatch = setInterval(() => {
    if (!deps.browser()) return
    const now = Date.now()
    const samples: CpuSample[] = []
    for (const metric of deps.app.getAppMetrics()) {
      let tabId: number | null = null
      for (const entry of deps.windows.regular()) {
        tabId = entry.value.browser.tabIdOfProcess(metric.pid)
        if (tabId !== null) break
      }
      if (tabId === null) continue
      samples.push({ id: String(tabId), cpuPercent: metric.cpu.percentCPUUsage, at: now })
    }
    for (const sample of samples) {
      const evaluation = evaluateCpu(cpuState, sample, merged)
      cpuState = evaluation.state
      if (evaluation.alarming.length > 0 || evaluation.recovered.length > 0) {
        deps.broadcast({ type: 'event', event: { app: 'cpu', alarming: evaluation.alarming, recovered: evaluation.recovered } })
      }
    }
  }, 5_000)
  return undefined
})
}

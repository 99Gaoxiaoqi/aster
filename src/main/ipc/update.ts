/**
 * The update-check IPC family: ask an http(s) feed whether a newer version exists.
 *
 * Owns: `aster:update:check` - one channel. The comparison itself is `update.ts` (a leaf); this file
 * validates the address, refuses anything that is not http(s) before it touches the network, and turns
 * "offline" into a sentence rather than an exception.
 *
 * Why this field comes through the door: `getVersion()` supplies the current version when the renderer
 * does not pass one.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { net } from 'electron'
import { handleIpc } from '../ipc-handle'

import { describeVerdict, verdictFor } from '../update'

export interface UpdateIpcDeps {
  /** Electron's `app`, for `getVersion()`. */
  app: Pick<Electron.App, 'getVersion'>
}

export function registerUpdateIpc(deps: UpdateIpcDeps): void {
handleIpc('aster:update:check', ['shell'], async (_event, feedUrl: unknown, current: unknown) => {
  const url = typeof feedUrl === 'string' ? feedUrl.trim() : ''
  const version = typeof current === 'string' && current.trim() !== '' ? current.trim() : deps.app.getVersion()
  let parsed: URL | null = null
  try {
    parsed = new URL(url)
  } catch {
    parsed = null
  }
  if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return { ok: false, reason: '更新地址必须是 http(s)' }
  }
  try {
    const response = await net.fetch(parsed.toString(), { headers: { accept: 'application/json' } })
    if (!response.ok) return { ok: false, reason: `更新源返回 ${response.status}` }
    const verdict = verdictFor(version, await response.json())
    return { ok: true, current: version, text: describeVerdict(version, verdict), verdict }
  } catch (error) {
    // Offline is the common case, and it is not an error the person needs to fix.
    return { ok: false, reason: `连不上更新源：${(error as Error).message}` }
  }
})
}

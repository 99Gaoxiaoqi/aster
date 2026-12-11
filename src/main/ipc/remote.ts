/**
 * The remote-access IPC family: the only way remote access is turned on, given a profile, re-keyed,
 * pointed at a tunnel, or retried.
 *
 * Owns: the ten `aster:remote:*` channels. Every one of them is a forward to `RemoteAccess` behind a
 * null check, and the null check is the contract: before bootstrap has built the instance the answer is
 * `null`, which the settings surface renders as "not ready" instead of guessing a state. Nothing here
 * decides anything on its own - if a handler starts making a decision, the decision belongs in
 * `remote-access.ts`, where it can be tested without an Electron runtime.
 *
 * Does not own: `RemoteAccess` itself (`remote-access.ts`), its construction (the `new RemoteAccess({})`
 * block stays in the composition root, together with the settings/secrets/profiles it is wired to), the
 * shutdown path (`app.on('will-quit')` closes the tunnel) or the profile-removal notice
 * (`aster:profiles:remove` tells it), both of which stay in the root.
 *
 * Why one field comes through the door: `remote` is a module-level `let` that bootstrap assigns, so a
 * value captured at registration would be `null` for ever. `RemoteState` is a type import.
 *
 * Registration: called from inside `registerIpc()`, in the same synchronous stretch as the first page
 * load - see the note at that call site. Handlers must exist before a renderer can invoke them.
 */

import { ipcMain } from 'electron'

import type { RemoteState } from '../../shared/remote'
import type { RemoteAccess } from '../remote-access'

export interface RemoteIpcDeps {
  /** The instance bootstrap builds; `null` until then, which is what every handler answers. */
  remote: () => RemoteAccess | null
}

export function registerRemoteIpc(deps: RemoteIpcDeps): void {
// ── Remote access ───────────────────────────────────────────────────────────────────────────
// The only way it is turned on, its Profile chosen, its key changed or its link retried. Every
// handler answers null before bootstrap has made the instance, which the surface reports as
// "not ready" rather than guessing a state.
ipcMain.handle('aster:remote:state', (): RemoteState | null => deps.remote()?.state() ?? null)
ipcMain.handle('aster:remote:token', (): string | null => deps.remote()?.token() ?? null)
ipcMain.handle('aster:remote:turnOn', async (_event, profileId: unknown): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.turnOn(String(profileId ?? ''))
)
ipcMain.handle('aster:remote:turnOff', async (): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.turnOff()
)
ipcMain.handle('aster:remote:setProfile', async (_event, profileId: unknown): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.setProfile(String(profileId ?? ''))
)
ipcMain.handle('aster:remote:rotateKey', async (): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.rotateKey()
)
ipcMain.handle('aster:remote:disconnectAll', async (): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.disconnectAll()
)
ipcMain.handle('aster:remote:setTunnel', async (_event, patch: { tunnel?: unknown; hostname?: unknown; token?: unknown } | undefined): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.setTunnel(patch ?? {})
)
ipcMain.handle('aster:remote:setAutoOff', (_event, hours: unknown): RemoteState | null =>
  deps.remote()?.setAutoOff(hours) ?? null
)
ipcMain.handle('aster:remote:retry', async (): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.retry()
)
}

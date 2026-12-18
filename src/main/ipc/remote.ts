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

import { handleIpc } from '../ipc-handle'

import type { NewRemoteKey, RemoteState } from '../../shared/remote'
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
handleIpc('aster:remote:state', ['shell'], (): RemoteState | null => deps.remote()?.state() ?? null)
handleIpc('aster:remote:token', ['shell'], (): string | null => deps.remote()?.token() ?? null)
handleIpc('aster:remote:keyToken', ['shell'], (_event, id: unknown): string | null =>
  deps.remote()?.keyToken(String(id ?? '')) ?? null
)
handleIpc('aster:remote:addKey', ['shell'], async (_event, name: unknown): Promise<NewRemoteKey | null> =>
  deps.remote() === null ? null : deps.remote()!.addKey(name)
)
handleIpc('aster:remote:revokeKey', ['shell'], async (_event, id: unknown): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.revokeKey(id)
)
handleIpc('aster:remote:renameKey', ['shell'], async (_event, id: unknown, name: unknown): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.renameKey(id, name)
)
handleIpc('aster:remote:dismissNewIp', ['shell'], (_event, id: unknown): RemoteState | null =>
  deps.remote()?.dismissNewIp(id) ?? null
)
handleIpc('aster:remote:turnOn', ['shell'], async (_event, profileId: unknown): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.turnOn(String(profileId ?? ''))
)
handleIpc('aster:remote:turnOff', ['shell'], async (): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.turnOff()
)
handleIpc('aster:remote:setProfile', ['shell'], async (_event, profileId: unknown): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.setProfile(String(profileId ?? ''))
)
handleIpc('aster:remote:rotateKey', ['shell'], async (): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.rotateKey()
)
handleIpc('aster:remote:disconnectAll', ['shell'], async (): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.disconnectAll()
)
handleIpc('aster:remote:setTunnel', ['shell'], async (_event, patch: { tunnel?: unknown; hostname?: unknown; token?: unknown } | undefined): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.setTunnel(patch ?? {})
)
handleIpc('aster:remote:setAutoOff', ['shell'], (_event, hours: unknown): RemoteState | null =>
  deps.remote()?.setAutoOff(hours) ?? null
)
handleIpc('aster:remote:retry', ['shell'], async (): Promise<RemoteState | null> =>
  deps.remote() === null ? null : deps.remote()!.retry()
)
}

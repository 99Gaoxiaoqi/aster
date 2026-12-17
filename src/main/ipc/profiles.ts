/**
 * The Profiles IPC family: the four channels the Profiles surface uses.
 *
 * Owns: `aster:profiles:*` - state, create, rename, remove.
 *
 * Does not own: what a Profile is or where its files live (`profile-store.ts`), what removing one does
 * to its spaces, tabs and partitions (`removeProfile` in the composition root - it has an order that
 * matters: detach tabs, move spaces, reopen, then clear the folders), or which Profile remote access
 * holds. The family forwards all four decisions.
 *
 * Two side effects are part of the contract, not incidental:
 *   create   broadcasts the new list, and tells remote access, because a Profile made while remote
 *            access is on is a candidate for it and the surface re-reads.
 *   remove   tells remote access after the removal too: removing the Profile remote access uses turns
 *            it off, and a removed Profile is not a session's to keep.
 *
 * Why these five fields come through the door: `profiles` and `remote` are module-level `let`s, and
 * `profileState`, `broadcast` and `removeProfile` are functions over the root's session state.
 *
 * Registration: called from inside `registerIpc()` where these four handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { ProfileStore } from '../profile-store'
import type { RemoteAccess } from '../remote-access'

/** The Profiles list as the shell receives it. */
interface ProfilesReport {
  profiles: Array<{ id: string; name: string; createdAt: number; spaceCount: number }>
  defaultProfileId: string
}

export interface ProfilesIpcDeps {
  /** The Profile store, read per call: null until bootstrap has created it. */
  profiles: () => ProfileStore | null
  /** The root's one assembly of the Profiles list. */
  profileState: () => ProfilesReport
  /** The shell's one broadcast channel. */
  broadcast: (event: unknown) => void
  /** Remote access, read per call: it is null until the first window exists. */
  remote: () => RemoteAccess | null
  /** The root's Profile deletion, with the order that makes it safe. */
  removeProfile: (profileId: string) => Promise<{ ok: boolean; reason?: string }>
}

export function registerProfilesIpc(deps: ProfilesIpcDeps): void {
handleIpc('aster:profiles:state', ['shell'], () => deps.profileState())
handleIpc('aster:profiles:create', ['shell'], (_event, name: string) => {
  const made = deps.profiles()?.create(name) ?? null
  if (made !== null) {
    deps.broadcast({ type: 'profiles', profiles: deps.profileState().profiles })
    // A Profile made while remote access is on is a candidate for it; the surface re-reads.
    deps.remote()?.profilesChanged()
  }
  return made
})
handleIpc('aster:profiles:rename', ['shell'], (_event, id: string, name: string) => {
  const renamed = deps.profiles()?.rename(id, name) ?? null
  if (renamed !== null) deps.broadcast({ type: 'profiles', profiles: deps.profileState().profiles })
  return renamed
})
handleIpc('aster:profiles:remove', ['shell'], async (_event, id: string) => {
  const result = await deps.removeProfile(id)
  // Removing the Profile remote access uses turns it off; a removed Profile is not a session's to keep.
  deps.remote()?.profilesChanged()
  return result
})
}

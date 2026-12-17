/**
 * The spaces IPC family: the workspace rows a Profile keeps, and which one is active.
 *
 * Owns: `aster:spaces:*` - state, create, rename, remove, activate, remember, setProfile.
 *
 * Does not own: what a space is, how its tabs are remembered or how it moves between Profiles
 * (`spaces-store.ts`). Three of the seven writes also tell the shell, because a space is drawn in the
 * same list as the Profiles and the surface re-reads that list rather than patching a row:
 * `create`, `remove` and `setProfile` broadcast `{ type: 'profiles' }`. `rename` and `activate` do not -
 * the first is drawn from the space's own row, the second changes which row is current in this window
 * only. That asymmetry is the contract, and it is why the three broadcasts are written out here rather
 * than hidden behind one helper.
 *
 * Why these three fields come through the door: `spaces` and `profiles` are module-level `let`s of the
 * composition root, and `profileState` is its one assembly of the Profiles list (it counts spaces per
 * Profile, so a copy here would drift the moment a space moved).
 *
 * Registration: called from inside `registerIpc()` where these seven handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { SpacesStore } from '../spaces-store'

/** The Profiles list as the shell receives it: what the surface re-reads after a space moves. */
interface ProfilesReport {
  profiles: Array<{ id: string; name: string; createdAt: number; spaceCount: number }>
  defaultProfileId: string
}

export interface SpacesIpcDeps {
  /** The spaces store, read per call: null until bootstrap has created it. */
  spaces: () => SpacesStore | null
  /** The shell's one broadcast channel. */
  broadcast: (event: unknown) => void
  /** The root's one assembly of the Profiles list. */
  profileState: () => ProfilesReport
}

export function registerSpacesIpc(deps: SpacesIpcDeps): void {
handleIpc('aster:spaces:state', ['shell'], () => deps.spaces()?.state() ?? null)
handleIpc('aster:spaces:create', ['shell'], (_event, name: string, colour: string) => {
  const made = deps.spaces()?.create(name, colour) ?? null
  if (made !== null) deps.broadcast({ type: 'profiles', profiles: deps.profileState().profiles })
  return made
})
handleIpc('aster:spaces:rename', ['shell'], (_event, id: string, name: string) => deps.spaces()?.rename(id, name) ?? null)
handleIpc('aster:spaces:remove', ['shell'], (_event, id: string) => {
  const removed = deps.spaces()?.remove(id) ?? false
  if (removed) deps.broadcast({ type: 'profiles', profiles: deps.profileState().profiles })
  return removed
})
handleIpc('aster:spaces:activate', ['shell'], (_event, id: string) => deps.spaces()?.activate(id) ?? null)
handleIpc('aster:spaces:remember', ['shell'], (_event, id: string, urls: string[], activeIndex: number) =>
  deps.spaces()?.remember(id, urls, activeIndex) ?? null
)
handleIpc('aster:spaces:setProfile', ['shell'], (_event, id: string, profileId: string) => {
  const moved = deps.spaces()?.setProfile(id, profileId) ?? null
  if (moved !== null) deps.broadcast({ type: 'profiles', profiles: deps.profileState().profiles })
  return moved
})
}

/**
 * The pinned-site IPC family: list the pins, add one, remove one.
 *
 * Owns: `aster:pins:*` - three channels, all three answered by the spaces store, which is the only
 * owner of the pin list (`aster:spaces:*` writes the rest of the same object).
 *
 * Why this field comes through the door: `spaces` is a module-level `let`, null until bootstrap has
 * created the store. Reading it per call is what keeps this file from holding a snapshot of
 * "which spaces store is current".
 *
 * Registration: called from inside `registerIpc()` where these three handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { SpacesStore } from '../spaces-store'

export interface PinsIpcDeps {
  /** The spaces store that owns the pins, read per call. */
  spaces: () => SpacesStore | null
}

export function registerPinsIpc(deps: PinsIpcDeps): void {
handleIpc('aster:pins:list', ['shell'], () => deps.spaces()?.state().pins ?? [])
handleIpc('aster:pins:add', ['shell'], (_event, url: string, title: string) => deps.spaces()?.addPin(url, title) ?? null)
handleIpc('aster:pins:remove', ['shell'], (_event, id: string) => deps.spaces()?.removePin(id) ?? false)
}

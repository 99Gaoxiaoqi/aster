import type { Session } from 'electron'

import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import type { PermissionSet } from '../../shared/extension-permissions'
import type { ExtensionManager } from './manager'
import { optionsPage, type LocalManifest } from './manifest'
import type { ManagedRow } from './management'
import type { ExtensionManagerLike } from './shims-host'

/** Per-profile extension manager view: extension sets are loaded in the profile's own session. */
export class ProfileExtensionManager implements ExtensionManagerLike {
  constructor(
    private readonly base: ExtensionManager,
    private readonly session: Session
  ) {}

  managedRows(): ManagedRow[] {
    return this.base.managedRows().map((row) => {
      const extension = this.session.extensions.getExtension(row.id)
      if (extension === null || extension === undefined) {
        const { manifest: _manifest, optionsUrl: _optionsUrl, ...rest } = row
        return { ...rest, enabled: false }
      }
      const manifest = extension.manifest as LocalManifest
      const page = optionsPage(manifest)
      return {
        ...row,
        enabled: true,
        manifest,
        optionsUrl: page === undefined ? null : new URL(page, extension.url).toString()
      }
    })
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.base.setEnabled(id, enabled)
    await this.sync(id, enabled)
  }

  async uninstall(id: string): Promise<void> {
    await this.base.uninstall(id)
    const loaded = this.session.extensions.getExtension(id)
    if (loaded !== null && loaded !== undefined) this.session.extensions.removeExtension(id)
  }

  granted(id: string): PermissionSet {
    return this.base.granted(id)
  }

  setGranted(id: string, granted: PermissionSet): void {
    this.base.setGranted(id, granted)
  }

  private async sync(id: string, enabled: boolean): Promise<void> {
    const loaded = this.session.extensions.getExtension(id)
    if (!enabled) {
      if (loaded !== null && loaded !== undefined) this.session.extensions.removeExtension(id)
      return
    }
    if (loaded !== null && loaded !== undefined) return
    const path = this.base.loadedPath(id)
    if (path === null) return
    try {
      await this.session.extensions.loadExtension(path)
    } catch (error) {
      console.warn(`[extensions] ${id}: not loaded in profile`, error)
    }
  }
}

type ProfileExtensionFactory = (profileId: string, session: Session) => void

let profileFactory: ProfileExtensionFactory | null = null
const pendingProfiles = new Map<string, Session>()

/** Called by extension setup once the default runtime is ready to build profile runtimes. */
export function setProfileExtensionFactory(factory: ProfileExtensionFactory): void {
  profileFactory = factory
  for (const [profileId, session] of pendingProfiles) {
    pendingProfiles.delete(profileId)
    factory(profileId, session)
  }
}

/**
 * Ensure a non-default profile session has its extension runtime. Called when the profile session
 * is created; before extension setup finishes it queues the session so startup order cannot drop it.
 */
export function ensureProfileExtensions(profileId: string, session: Session): void {
  if (profileId === DEFAULT_PROFILE_ID) return
  if (profileFactory === null) {
    pendingProfiles.set(profileId, session)
    return
  }
  profileFactory(profileId, session)
}

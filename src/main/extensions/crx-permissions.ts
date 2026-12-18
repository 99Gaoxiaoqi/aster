import { isAbsolute, relative } from 'node:path'
import { webContents as allWebContents, type Session } from 'electron'

import {
  addGrants,
  badPattern,
  containsAll,
  EMPTY_SET,
  ERRORS,
  grantedOptional,
  heldPermissions,
  isEmpty,
  permissionSet,
  toRemove,
  toRequest,
  type PermissionSet
} from '../../shared/extension-permissions'
import type { CrxEvent } from '../../shared/extensions'

import { writeGrants } from './granted-folder'
import type { Caller } from './shims-host'

/** What the user granted each extension, kept in the profile's extensions.json. */
export interface GrantStore {
  granted(id: string): PermissionSet
  setGranted(id: string, granted: PermissionSet): void
}

const RELOAD_AFTER_MS = 400

/**
 * chrome.permissions for one session's extensions: what an extension holds is its manifest's
 * required permissions and hosts plus the optional ones the user allowed, kept per extension in
 * extensions.json until it is removed. Electron's own chrome.permissions compares host patterns as
 * text and grants without asking, so the shims answer instead.
 */
export class ChromePermissions {
  private readonly asking = new Map<string, Promise<unknown>>()
  private readonly reloads = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly opts: {
      session: Session
      store: GrantStore
      ask: (caller: Caller, missing: PermissionSet) => Promise<boolean>
      notify: (extensionId: string, event: CrxEvent) => void
      /** Where managed extension folders live; a folder outside it is never rewritten. */
      extensionsFolder: string
    }
  ) {}

  private granted(id: string): PermissionSet {
    return this.opts.store.granted(id) ?? EMPTY_SET
  }

  /** What it holds now: its manifest's required set and the optional grants still listed. */
  held(caller: Caller): PermissionSet {
    return heldPermissions(caller.manifest, this.granted(caller.extensionId))
  }

  getAll(caller: Caller): PermissionSet {
    return this.held(caller)
  }

  contains(caller: Caller, arg: unknown): boolean {
    const asked = permissionSet(arg)
    const bad = badPattern(asked)
    if (bad) throw new Error(bad)
    return containsAll(this.held(caller), asked)
  }

  /**
   * chrome.permissions.request: during a click (`gesture`, the page's user activation), for what
   * the manifest lists. What it holds already is granted at once; the rest asks the user, one
   * question at a time per extension.
   */
  async request(caller: Caller, arg: unknown, gesture: boolean): Promise<boolean> {
    if (!gesture) throw new Error(ERRORS.gesture)
    const asked = permissionSet(arg)
    const first = toRequest(caller.manifest, this.granted(caller.extensionId), asked)
    if ('error' in first) throw new Error(first.error)
    if (isEmpty(first.missing)) return true
    const previous = this.asking.get(caller.extensionId) ?? Promise.resolve()
    const turn = previous.then(async () => {
      const extension = this.opts.session.extensions.getExtension(caller.extensionId)
      if (extension === null || extension === undefined) return false
      const current: Caller = { extensionId: caller.extensionId, manifest: extension.manifest as Caller['manifest'] }
      const next = toRequest(current.manifest, this.granted(caller.extensionId), asked)
      if ('error' in next) throw new Error(next.error)
      if (isEmpty(next.missing)) return true
      if (!(await this.opts.ask(current, next.missing))) return false
      const after = this.opts.session.extensions.getExtension(caller.extensionId)
      if (after === null || after === undefined) return false
      this.grant(caller.extensionId, next.missing)
      return true
    })
    const settled = turn.catch(() => {})
    this.asking.set(caller.extensionId, settled)
    void settled.then(() => {
      if (this.asking.get(caller.extensionId) === settled) this.asking.delete(caller.extensionId)
    })
    return turn
  }

  private grant(id: string, more: PermissionSet): void {
    this.opts.store.setGranted(id, addGrants(this.granted(id), more))
    this.opts.notify(id, { name: 'permissions.onAdded', args: [more] })
    void this.apply(id, { reload: true })
  }

  /** chrome.permissions.remove: optional ones only (a required one is an error, as Chrome's). */
  remove(caller: Caller, arg: unknown): boolean {
    const extension = this.opts.session.extensions.getExtension(caller.extensionId)
    if (extension === null || extension === undefined) return false
    const r = toRemove(extension.manifest as Caller['manifest'], this.granted(caller.extensionId), permissionSet(arg))
    if ('error' in r) throw new Error(r.error)
    if (isEmpty(r.removed)) return true
    this.opts.store.setGranted(caller.extensionId, r.granted)
    this.opts.notify(caller.extensionId, { name: 'permissions.onRemoved', args: [r.removed] })
    void this.apply(caller.extensionId, { reload: true })
    return true
  }

  /** Whether Aster keeps this extension's files (a store install/package), so grants can be written. */
  private keepsFiles(path: string): boolean {
    if (this.opts.extensionsFolder === '') return false
    const rel = relative(this.opts.extensionsFolder, path)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  }

  /**
   * Write grants into a managed folder's manifest. A host change loads the extension again so
   * Electron's own enforcement sees it; pages open in tabs (the options page that asked) reload too.
   */
  private async apply(id: string, opts: { reload?: boolean } = {}): Promise<void> {
    const extension = this.opts.session.extensions.getExtension(id)
    if (extension === null || extension === undefined || !this.keepsFiles(extension.path)) return
    const granted = grantedOptional(extension.manifest as Caller['manifest'], this.granted(id))
    try {
      const change = await writeGrants(extension.path, granted)
      if (change !== 'hosts') return
      clearTimeout(this.reloads.get(id))
      const timer = setTimeout(() => void this.reload(id, extension.path), opts.reload ? RELOAD_AFTER_MS : 0)
      timer.unref?.()
      this.reloads.set(id, timer)
    } catch (error) {
      console.warn(`[extensions] ${id}: grants not written`, error)
    }
  }

  private async reload(id: string, path: string): Promise<void> {
    this.reloads.delete(id)
    const extension = this.opts.session.extensions.getExtension(id)
    if (extension === null || extension === undefined || extension.path !== path) return
    const pages = allWebContents
      .getAllWebContents()
      .filter((wc) => !wc.isDestroyed() && wc.session === this.opts.session && wc.getURL().startsWith(extension.url))
    this.opts.session.extensions.removeExtension(id)
    try {
      await this.opts.session.extensions.loadExtension(path)
    } catch (error) {
      console.warn(`[extensions] ${id}: not loaded again`, error)
      return
    }
    for (const wc of pages) if (!wc.isDestroyed()) wc.reload()
  }

  dispose(): void {
    for (const timer of this.reloads.values()) clearTimeout(timer)
    this.reloads.clear()
  }
}

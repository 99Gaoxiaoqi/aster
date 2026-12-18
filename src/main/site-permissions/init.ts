/**
 * Site permissions, wired to the app's profile layout instead of reaching for it.
 *
 * This block used to live inside the 5,388-line composition root, where every change to it was a change
 * to the file three parallel lines queue behind. The behaviour below is the same code; what is new is
 * only the shape - every fact this module needs about the app arrives through `deps`, so nothing here
 * imports `index.ts`. An import back would rebuild the tangle the extraction is undoing.
 *
 * Deletion test: with this file gone, `index.ts` has to answer "may this page use the microphone",
 * remember the answer per profile, and refuse everything else again. The layer carries the policy; it
 * does not forward it.
 */

import { app, dialog, webContents as allContents, type BrowserWindow, type Session } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import type { BrowserNote } from '../../shared/browser-note'
import { isDeviceKind, type DeviceKind } from '../../shared/devices'
import { getAgentPermissionBridge } from '../agent-permission-bridge'
import { createDeviceChooser } from '../device-chooser'
import { agentSitePolicy } from './agent-policy'
import {
  alwaysOpenedScheme,
  decisionFor,
  externalScheme,
  mapPermission,
  neverOpenedScheme,
  originOf,
  requestText,
  sanitizeDecisions,
  withDecision,
  type SitePermission,
  type SitePermissionDecision
} from '../../shared/site-permissions'

/** What an openExternal request gets before the site decision is consulted. */
const externalAnswer = (details: { externalURL?: string } | undefined): 'allow' | 'deny' | 'ask' => {
  const scheme = externalScheme(details?.externalURL ?? '')
  if (scheme === null || neverOpenedScheme(scheme)) return 'deny'
  if (alwaysOpenedScheme(scheme)) return 'allow'
  return 'ask'
}

export interface SitePermissionDeps {
  /** A profile's file. Where profiles put their files stays a property of the composition root. */
  profileFile: (profileId: string, file: string) => string
  /** The window a system dialog hangs from, read when asked: the app replaces it on relaunch. */
  parentWindow: () => BrowserWindow | null
  /** The profile whose pages are the ones that carry no profile id of their own. */
  defaultProfileId: string
  /** Injectable for tests; production reads the running agent host through the permission bridge. */
  agentTab?: (contentsId: number) => { id: number; profileId: string | null } | null
  onAgentDecision?: (event: { tabId: number; note: BrowserNote }) => void
}

export interface SitePermissions {
  /** Ask, remember, refuse - for one browsing session that belongs to `profileId`. */
  install: (session: Session, profileId?: string) => void
  /** The same question in a private window: asked, never remembered. */
  installPrivate: (session: Session) => void
  /** Drop a deleted profile's cached decisions. */
  forget: (profileId: string) => void
}

/**
 * Site permissions: ask, remember, refuse everything nobody approved.
 *
 * Until this existed nothing answered "may this page use the microphone", which means Electron's default
 * did - a default that changes between versions and that nobody chose. The handler goes on every session,
 * because a handler on one is a handler that a second partition walks around.
 *
 * The question is a system dialog on purpose: it has to be answerable with the app behind another window,
 * and a browser that asks from a panel drawn under the page is asking from where the person cannot see.
 */
export function initSitePermissions(deps: SitePermissionDeps): SitePermissions {
  const { profileFile, parentWindow, defaultProfileId } = deps

  const sitePermissionFile = (profileId: string = defaultProfileId): string =>
    profileFile(profileId, 'site-permissions.json')

  /**
   * Each profile's remembered site decisions, loaded once.
   *
   * A permission is part of what a profile is: "this microphone may be used" said while signed in to a work
   * account must not silently apply to a personal profile, and nothing outside that profile's own pages may
   * grant it. Default's file is the one that existed before profiles, at the same path.
   */
  const siteDecisionsByProfile = new Map<string, SitePermissionDecision[]>()

  function siteDecisionsFor(profileId: string): SitePermissionDecision[] {
    const cached = siteDecisionsByProfile.get(profileId)
    if (cached !== undefined) return cached
    let loaded: SitePermissionDecision[] = []
    try {
      loaded = sanitizeDecisions(JSON.parse(readFileSync(sitePermissionFile(profileId), 'utf8')))
    } catch {
      loaded = []
    }
    siteDecisionsByProfile.set(profileId, loaded)
    return loaded
  }

  function writeSitePermissions(profileId: string): void {
    try {
      writeFileSync(
        sitePermissionFile(profileId),
        JSON.stringify({ version: 1, decisions: siteDecisionsFor(profileId) }, null, 2),
        'utf8'
      )
    } catch {
      // A failed write must not turn into a granted permission somewhere else.
    }
  }

  const DEVICE_LABEL: Record<DeviceKind, string> = {
    serial: '串口设备',
    hid: 'HID 设备',
    usb: 'USB 设备',
    bluetooth: '蓝牙设备'
  }

  /** The minimal chooser: a native dialog listing the devices present when the request arrived. */
  async function pickDevice(kind: DeviceKind, origin: string, devices: readonly { id: string; name: string; detail?: string }[]): Promise<string | null> {
    const candidate = parentWindow()
    const parent = candidate === null || candidate.isDestroyed() ? undefined : candidate
    const label = DEVICE_LABEL[kind]
    if (devices.length === 0) {
      const options: Electron.MessageBoxOptions = {
        type: 'info',
        buttons: ['好'],
        defaultId: 0,
        cancelId: 0,
        message: `${origin} 想使用${label}，但没有找到设备。`
      }
      if (parent === undefined) await dialog.showMessageBox(options)
      else await dialog.showMessageBox(parent, options)
      return null
    }
    const buttons = [
      ...devices.map((device) => (device.detail ? `${device.name}（${device.detail}）` : device.name)),
      '取消'
    ]
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      buttons,
      defaultId: 0,
      cancelId: devices.length,
      noLink: true,
      message: `${origin} 想使用${label}：`
    }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    if (answer.response >= devices.length) return null
    return devices[answer.response]?.id ?? null
  }

  const deviceChooser = createDeviceChooser({
    pick: pickDevice,
    contentsOf: (frame) => {
      try {
        return allContents.fromFrame(frame as Electron.WebFrameMain) ?? null
      } catch {
        return null
      }
    },
    log: (line) => console.log(`[devices] ${line}`)
  })
  // Bluetooth's chooser is a webContents event, not a session one; attach it as pages are made.
  app.on('web-contents-created', (_event, contents) => deviceChooser.installContents(contents))

  async function askSitePermission(
    profileId: string | null,
    origin: string,
    permission: SitePermission
  ): Promise<boolean> {
    const decisions = profileId === null ? [] : siteDecisionsFor(profileId)
    const remembered = decisionFor(decisions, origin, permission)
    if (remembered !== null) return remembered

    const options: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: ['不允许', '允许'],
      defaultId: 0,
      cancelId: 0,
      message: requestText(origin, permission),
      // A private window has no profile to remember in: the checkbox would promise a memory the next
      // window must not have.
      ...(profileId === null ? {} : { checkboxLabel: '记住这个决定', checkboxChecked: false })
    }
    const candidate = parentWindow()
    const parent = candidate === null || candidate.isDestroyed() ? undefined : candidate
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)

    const allowed = answer.response === 1
    if (profileId !== null && answer.checkboxChecked) {
      siteDecisionsByProfile.set(profileId, withDecision(decisions, { origin, permission, allowed, updatedAt: Date.now() }))
      writeSitePermissions(profileId)
    }
    return allowed
  }

  /**
   * #239: a tab the agent owns answers without a native dialog. A remembered decision still wins;
   * otherwise the request is refused and recorded in the conversation. Null means this page is not
   * an agent-owned tab and follows the person's normal dialog path.
   */
  function answerAgentTab(
    contentsId: number,
    profileId: string | null,
    origin: string,
    permission: SitePermission
  ): { allowed: boolean; remembered: boolean } | null {
    const bridge = getAgentPermissionBridge()
    const agent = deps.agentTab?.(contentsId) ?? bridge?.agentTab(contentsId) ?? null
    if (agent === null) return null
    const decisions = profileId === null ? [] : siteDecisionsFor(profileId)
    const policy = agentSitePolicy(decisionFor(decisions, origin, permission))
    const note: BrowserNote = {
      kind: 'permission',
      origin,
      permission,
      decision: policy.allowed ? 'allowed' : 'denied',
      remembered: policy.remembered
    }
    if (deps.onAgentDecision !== undefined) deps.onAgentDecision({ tabId: agent.id, note })
    else bridge?.note(note)
    return policy
  }

  function installSitePermissions(session: Session, profileId: string = defaultProfileId): void {
    deviceChooser.installSession(session)
    session.setPermissionRequestHandler((contents, permission, callback, details) => {
      const requestDetails = details as { requestingUrl?: string; requestingOrigin?: string } | undefined
      const origin = originOf(requestDetails?.requestingUrl ?? requestDetails?.requestingOrigin ?? '')
      // A device request is answered by the chooser (select-* events) and the device permission handler;
      // the site-level question is only whether this is a web page that may ask.
      if (isDeviceKind(permission)) {
        callback(origin !== null)
        return
      }
      if (permission === 'openExternal') {
        const external = externalAnswer(details as { externalURL?: string } | undefined)
        if (external !== 'ask') {
          callback(external === 'allow')
          return
        }
      }
      const mapped = mapPermission(permission)
      // Unmapped and non-web: refused here rather than delegated, because Electron's default for a kind
      // nobody handles is not a decision.
      if (mapped === null || origin === null) {
        callback(false)
        return
      }
      const agent = answerAgentTab(contents.id, profileId, origin, mapped)
      if (agent !== null) {
        callback(agent.allowed)
        return
      }
      void askSitePermission(profileId, origin, mapped).then((allowed) => callback(allowed), () => callback(false))
    })

    // The synchronous form too: a page can ask without a request being shown (a feature check), and the
    // answer has to come from the same decisions rather than a second, disagreeing source.
    session.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
      const origin = originOf(requestingOrigin)
      if (isDeviceKind(permission)) return origin !== null
      const mapped = mapPermission(permission)
      if (mapped === null || origin === null) return false
      return decisionFor(siteDecisionsFor(profileId), origin, mapped) === true
    })
  }

  /**
   * Site permissions in a private window.
   *
   * The question is the same, but nothing is remembered: a private window neither reads a profile's
   * decisions nor writes one. A remembered "microphone: yes" from a normal window must not be silently
   * granted to a page somebody opened privately, and a private grant must not outlive the window.
   */
  function installPrivateSitePermissions(session: Session): void {
    deviceChooser.installSession(session)
    session.setPermissionRequestHandler((contents, permission, callback, details) => {
      const requestDetails = details as { requestingUrl?: string; requestingOrigin?: string } | undefined
      const origin = originOf(requestDetails?.requestingUrl ?? requestDetails?.requestingOrigin ?? '')
      if (isDeviceKind(permission)) {
        callback(origin !== null)
        return
      }
      if (permission === 'openExternal') {
        const external = externalAnswer(details as { externalURL?: string } | undefined)
        if (external !== 'ask') {
          callback(external === 'allow')
          return
        }
      }
      const mapped = mapPermission(permission)
      if (mapped === null || origin === null) {
        callback(false)
        return
      }
      const agent = answerAgentTab(contents.id, null, origin, mapped)
      if (agent !== null) {
        callback(agent.allowed)
        return
      }
      void askSitePermission(null, origin, mapped).then((allowed) => callback(allowed), () => callback(false))
    })
    session.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
      isDeviceKind(permission) && originOf(requestingOrigin) !== null
    )
  }

  return {
    install: installSitePermissions,
    installPrivate: installPrivateSitePermissions,
    forget: (profileId: string): void => {
      siteDecisionsByProfile.delete(profileId)
    }
  }
}

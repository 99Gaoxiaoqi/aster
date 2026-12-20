/**
 * The settings and profile IPC families, assembled in one place.
 *
 * The fourth of six subsystems (#114). These ten families are the ones that answer "how is this
 * install configured": the settings file, profiles and spaces, the pins and toolbar that hold a
 * profile's shape, routes and keybindings, the window layout and zoom a person sets once, and the
 * import that fills a fresh profile from another browser.
 *
 * They are grouped here because they all write a store the next window reads, and because their
 * readers are the same two: the settings dialog and the shell's own chrome. None of them starts the
 * agent, owns a page, or registers a channel another family also registers.
 *
 * `broadcast`, `windows`, `browser` and `browserFor` come from the shared face (`RootServices`):
 * they are the four root readings this subsystem shares with others. The rest is its own business.
 */

import type { ImportHost } from '../../import/coordinator'
import type { ImportSourceId } from '../../../shared/import'
import type { KeyOverrides } from '../../keybindings'
import type { ProfileStore } from '../../profile-store'
import type { RemoteAccess } from '../../remote-access'
import type { SettingsStore } from '../../settings-store'
import type { SkillMarket } from '../../skill-market'
import type { SpacesStore } from '../../spaces-store'
import type { ToolbarStore } from '../../toolbar-store'
import type { ZoomStore } from '../../zoom-store'
import { registerImportIpc } from '../import'
import { registerKeybindingsIpc } from '../keybindings'
import { registerLayoutIpc } from '../layout'
import { registerPinsIpc } from '../pins'
import { registerProfilesIpc } from '../profiles'
import { registerRoutesIpc } from '../routes'
import { registerSettingsIpc } from '../settings'
import { registerSettingsBackupIpc } from '../settings-backup'
import { registerSettingsResetIpc } from '../settings-reset'
import { registerSpacesIpc } from '../spaces'
import { registerToolbarIpc } from '../toolbar'
import { registerZoomIpc } from '../zoom'
import type { RootServices } from '../root-services'

/** The Profiles list as the shell receives it; both families take the same shape. */
interface ProfilesReport {
  profiles: Array<{ id: string; name: string; createdAt: number; spaceCount: number }>
  defaultProfileId: string
}

export interface SettingsProfilesDeps {
  /** The settings store, read per call: null until bootstrap has opened the file. */
  readonly settings: () => SettingsStore | null
  /** The skill market settings can refresh, read per call. */
  readonly market: () => SkillMarket | null
  /** Rebuilds the native application menu with the current language. */
  readonly appMenu: { install: () => void }
  /** Re-applies a saved proxy to every session. */
  readonly applyProxyToSessions: (proxy: ReturnType<SettingsStore['getProxy']>) => void
  /** The Profiles store, read per call. */
  readonly profiles: () => ProfileStore | null
  /** The root's one assembly of the Profiles list. */
  readonly profileState: () => ProfilesReport
  /** Remote access, read per call: null until the first window exists. */
  readonly remote: () => RemoteAccess | null
  /** The root's Profile deletion, with the order that makes it safe. */
  readonly removeProfile: (profileId: string) => Promise<{ ok: boolean; reason?: string }>
  /** The spaces store, read per call. */
  readonly spaces: () => SpacesStore | null
  /** The overrides currently in force. */
  readonly keyOverrides: () => KeyOverrides
  /** The one write door: the root stays the owner of the variable. */
  readonly setKeyOverrides: (next: KeyOverrides) => void
  /** Electron's `app`, narrowed to `getPath` for the keybindings file. */
  readonly app: Pick<Electron.App, 'getPath'>
  /** The pins store behind the toolbar, read per call. */
  readonly toolbarStore: () => ToolbarStore | null
  /** The shared zoom store, read per call. */
  readonly zoomStore: () => ZoomStore | null
  /** Where a browser keeps its profiles, or null when it is not installed. */
  readonly importSourceRoot: (id: ImportSourceId) => string | null
  /** The host object the import coordinator drives. */
  readonly importHost: () => ImportHost
}

export function assembleSettingsProfiles(root: RootServices, deps: SettingsProfilesDeps): void {
  registerSettingsIpc({
    settings: deps.settings,
    market: deps.market,
    broadcast: root.broadcast,
    appMenu: deps.appMenu,
    applyProxyToSessions: deps.applyProxyToSessions,
    windows: root.windows,
    app: deps.app
  })
  const settingsEffects = {
    settings: deps.settings,
    agent: () => root.agent,
    activityRuntime: () => root.activityRuntime,
    applyProxyToSessions: deps.applyProxyToSessions,
    refreshLinkMode: () => {
      for (const entry of root.windows.all()) entry.value.browser.refreshLinkMode()
    },
    broadcast: root.broadcast,
    appMenu: deps.appMenu
  }
  registerSettingsResetIpc(settingsEffects)
  registerSettingsBackupIpc(settingsEffects)
  registerImportIpc({ importSourceRoot: deps.importSourceRoot, importHost: deps.importHost })
  registerRoutesIpc({ settings: deps.settings, browser: () => root.browser })
  registerSpacesIpc({ spaces: deps.spaces, broadcast: root.broadcast, profileState: deps.profileState })
  registerProfilesIpc({
    profiles: deps.profiles,
    profileState: deps.profileState,
    broadcast: root.broadcast,
    remote: deps.remote,
    removeProfile: deps.removeProfile
  })
  registerPinsIpc({ spaces: deps.spaces })
  registerKeybindingsIpc({
    keyOverrides: deps.keyOverrides,
    setKeyOverrides: deps.setKeyOverrides,
    windows: root.windows,
    app: deps.app
  })
  registerLayoutIpc({ browserFor: root.browserFor })
  registerToolbarIpc({ toolbarStore: deps.toolbarStore })
  registerZoomIpc({ browserFor: root.browserFor, zoomStore: deps.zoomStore })
}

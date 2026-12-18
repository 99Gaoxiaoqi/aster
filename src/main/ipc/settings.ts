/**
 * The settings IPC family: what the settings store keeps, and who has to be told when it changes.
 *
 * Owns: `aster:settings:*` except the three writes whose effect is "tell the agent process now" -
 * those live in `settings-agent.ts`, and the split is by who must hear about the write, not by name:
 *   get, read, write   the store's own value, no announcement
 *   language           the shell, the Little Window and the native menu all draw strings, and the menu
 *                      was built once at startup with the language of that moment - so a language that
 *                      actually changed is broadcast and the menu is rebuilt
 *   skills             the stored market address and hidden sites
 *   skillsWrite        a changed market address refetches the market and rebroadcasts its view
 *
 * And four more channels that used to sit in the root under their own prefixes, because they answer the
 * same question - "settings was written, who has to hear about it" - and not because the names looked
 * alike:
 *   aster:proxy:read / write           a saved proxy is re-applied to every session
 *   aster:behaviour:read / write       the quick-look link mode reaches pages that are already open
 *   aster:firstrun:done                one-way: the wizard says it is done, nothing to un-say
 *
 * Does not own: what a setting is, its defaults, or how it is stored (`settings-store.ts`); the
 * language table; the market's refresh policy (`skill-market.ts`); the menu's construction
 * (`app-menu/`). Every handler here reads a value or forwards a write and then announces it - none of
 * them decides what the value means.
 *
 * Why these four fields come through the door:
 *   settings   a module-level `let`, null until bootstrap has opened the file; a value captured at
 *              registration would freeze that null and every write would silently answer its default
 *   market     the same - a `let` assigned after the first window, and `skillsWrite` is its first reader
 *   broadcast  live wiring of the shell (`broadcast` in `src/main/index.ts`)
 *   appMenu    built by `initAppMenu` in the composition root; passing `{ install }` forwards, a copy
 *              would be a second menu
 *
 * Registration: called from inside `registerIpc()` where these handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { join } from 'node:path'
import { handleIpc } from '../ipc-handle'
import { readRecentLog } from '../unexpected-errors'

import type { AppearanceSettings, BehaviourSettings, ProxySettings } from '../../shared/types'
import { readSessionMigrationNotice } from '../session-partition'
import type { SkillMarket } from '../skill-market'
import type { SettingsStore } from '../settings-store'

export interface SettingsIpcDeps {
  /** The settings store, read per call: null until bootstrap has opened the file. */
  settings: () => SettingsStore | null
  /** The market, read per call: null until the first window exists. */
  market: () => SkillMarket | null
  /** The shell's one broadcast channel - the renderer, the Little Window and the tray all listen. */
  broadcast: (event: unknown) => void
  /** Rebuilds the native application menu with the current language. */
  appMenu: { install: () => void }
  /** Re-applies a saved proxy to every session (default, page and private). */
  applyProxyToSessions: (proxy: ReturnType<SettingsStore['getProxy']>) => void
  /** The live windows, whose page views keep the quick-look link mode. */
  windows: { all(): Array<{ value: { browser: { refreshLinkMode(): void } } }> }
  /** Electron's `app`, narrowed to `getPath` for the session-migration marker. */
  app: Pick<Electron.App, 'getPath'>
}

export function registerSettingsIpc(deps: SettingsIpcDeps): void {
handleIpc('aster:settings:get', ['shell', 'little'], () => deps.settings()?.publicPath())
handleIpc('aster:settings:read', ['shell'], () => deps.settings()?.getAppearance() ?? null)
handleIpc('aster:settings:write', ['shell'], (_event, patch: Partial<AppearanceSettings>) => deps.settings()?.setAppearance(patch) ?? null)
/**
 * Writing a language publishes it. A language is not one window's private value: the shell, the Little
 * Window and the native application menu all draw strings, and the menu was built once at startup with
 * the language of that moment. Broadcasting is the path the shell already listens on, so a reader who
 * picks a language in Settings does not have to reload to see it everywhere.
 */
handleIpc('aster:settings:language', ['shell'], (_event, language: string) => {
  const previous = deps.settings()?.getLanguage() ?? 'system'
  const written = deps.settings()?.setLanguage(language) ?? 'system'
  if (written !== previous) {
    deps.broadcast({ type: 'settings', settings: deps.settings()?.publicPath() })
    deps.appMenu.install()
  }
  return written
})
handleIpc('aster:settings:skills', ['shell'], () => deps.settings()?.getSkillsSettings() ?? { skillsMarketUrl: '', hiddenSelectionSites: [] })
handleIpc('aster:settings:skillsWrite', ['shell'], (_event, patch: { skillsMarketUrl?: string; hiddenSelectionSites?: string[] }) => {
    const previous = deps.settings()?.getSkillsSettings().skillsMarketUrl ?? ''
    const saved = deps.settings()?.setSkillsSettings(patch) ?? { skillsMarketUrl: '', hiddenSelectionSites: [] }
    deps.broadcast({ type: 'settings', settings: deps.settings()?.publicPath() })
    if (saved.skillsMarketUrl !== '' && saved.skillsMarketUrl !== previous) {
      void deps.market()?.refresh(saved.skillsMarketUrl).then((view) => {
        deps.market()?.autoUpdate(saved.skillsMarketUrl)
        deps.broadcast({ type: 'market', view })
      })
    }
    return saved
})

handleIpc('aster:firstrun:done', ['shell'], () => deps.settings()?.markFirstRunDone() ?? false)

handleIpc('aster:proxy:read', ['shell'], () => deps.settings()?.getProxy() ?? null)

handleIpc('aster:proxy:write', ['shell'], (_event, patch: ProxySettings) => {
  const saved = deps.settings()?.setProxy(patch) ?? null
  if (saved !== null) {
    deps.applyProxyToSessions(saved ?? undefined)
  }
  return saved
})

handleIpc('aster:behaviour:read', ['shell'], () => {
  const behaviour = deps.settings()?.getBehaviour() ?? null
  if (behaviour === null) return null
  return {
    ...behaviour,
    sessionMigrationNotice: readSessionMigrationNotice(join(deps.app.getPath('userData'), 'session-migration.json'))
  }
})

handleIpc('aster:logs:recent', ['shell'], () => readRecentLog(deps.app.getPath('userData')))

handleIpc('aster:behaviour:write', ['shell'], (_event, patch: Partial<BehaviourSettings>) => {
  const saved = deps.settings()?.setBehaviour(patch) ?? null
  // The page preload keeps this one as a boolean; a change has to reach pages that are already open.
  if (patch.openLinksInQuickLook !== undefined) {
    for (const entry of deps.windows.all()) entry.value.browser.refreshLinkMode()
  }
  return saved
})
}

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

import { ipcMain } from 'electron'

import type { AppearanceSettings } from '../../shared/types'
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
}

export function registerSettingsIpc(deps: SettingsIpcDeps): void {
ipcMain.handle('aster:settings:get', () => deps.settings()?.publicPath())
ipcMain.handle('aster:settings:read', () => deps.settings()?.getAppearance() ?? null)
ipcMain.handle('aster:settings:write', (_event, patch: Partial<AppearanceSettings>) => deps.settings()?.setAppearance(patch) ?? null)
/**
 * Writing a language publishes it. A language is not one window's private value: the shell, the Little
 * Window and the native application menu all draw strings, and the menu was built once at startup with
 * the language of that moment. Broadcasting is the path the shell already listens on, so a reader who
 * picks a language in Settings does not have to reload to see it everywhere.
 */
ipcMain.handle('aster:settings:language', (_event, language: string) => {
  const previous = deps.settings()?.getLanguage() ?? 'system'
  const written = deps.settings()?.setLanguage(language) ?? 'system'
  if (written !== previous) {
    deps.broadcast({ type: 'settings', settings: deps.settings()?.publicPath() })
    deps.appMenu.install()
  }
  return written
})
ipcMain.handle('aster:settings:skills', () => deps.settings()?.getSkillsSettings() ?? { skillsMarketUrl: '', hiddenSelectionSites: [] })
ipcMain.handle('aster:settings:skillsWrite', (_event, patch: { skillsMarketUrl?: string; hiddenSelectionSites?: string[] }) => {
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
}

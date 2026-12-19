/**
 * Reset-to-defaults IPC: the table the renderer compares against, and the two writes (one key or one
 * page). The work lives in `main/settings-reset.ts`; this file is only the channel wiring.
 */
import { handleIpc } from '../ipc-handle'
import { resetSettings, settingsResetTable, type SettingsResetEffects } from '../settings-reset'

export function registerSettingsResetIpc(deps: SettingsResetEffects): void {
  handleIpc('aster:settings:resetTable', ['shell'], () => settingsResetTable())
  handleIpc('aster:settings:resetKey', ['shell'], (_event, key: unknown) =>
    typeof key === 'string' ? resetSettings(deps, { key }) : null
  )
  handleIpc('aster:settings:resetPage', ['shell'], (_event, page: unknown) =>
    typeof page === 'string' ? resetSettings(deps, { page }) : null
  )
}

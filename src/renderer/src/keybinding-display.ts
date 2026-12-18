/**
 * The keybinding settings row, written the way this platform writes a shortcut.
 *
 * The saved override is still the action table's Electron spelling (`CmdOrCtrl+Shift+T`): that is
 * what the main-process matcher reads. The reader gets the platform's own words - `Ctrl+Shift+T` on
 * Windows/Linux, `⇧⌘T` on macOS - through the same `acceleratorText` table the menu and palette use,
 * so three surfaces cannot disagree about one key.
 */
import { acceleratorText, currentAcceleratorPlatform, type AcceleratorPlatform } from '../../shared/accelerator'

export interface KeybindingDisplayRow {
  readonly accelerator: string | null
  readonly override: string | null
}

/** One row's key in platform form, or null when the row has no key (the caller shows its "none" word). */
export const keybindingDisplay = (
  row: KeybindingDisplayRow,
  platform: AcceleratorPlatform = currentAcceleratorPlatform()
): string | null => acceleratorText(row.override ?? row.accelerator, platform)

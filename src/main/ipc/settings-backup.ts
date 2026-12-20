/**
 * Settings backup IPC: the four channels behind the General page's Backup & Restore card.
 *
 * The main process owns the whole operation: the native pickers, reading/writing the file, per-key
 * validation, the writes themselves and the one-level undo snapshot. The renderer asks, shows what
 * comes back, and asks again - it never sends setting values it wants written. `apply` takes no
 * arguments: it commits the last preview this process produced, revalidated against the whitelist.
 *
 * The state machine lives in `main/settings-backup.ts` (`createSettingsBackupController`); this file
 * only supplies Electron's two dialogs and the disk, and registers the channels.
 */
import { promises as fs } from 'node:fs'
import { dialog, type OpenDialogOptions, type SaveDialogOptions } from 'electron'

import { SETTINGS_BACKUP_MAX_BYTES } from '../../shared/settings-backup'
import {
  createSettingsBackupController,
  type SettingsBackupEffects,
  type SettingsBackupIo
} from '../settings-backup'
import { handleIpc } from '../ipc-handle'

export interface SettingsBackupIpcOptions {
  /** Test seam for the export timestamp and default filename. */
  now?: () => Date
  /** Test seam standing in for the two native pickers. */
  pick?: {
    save(options: SaveDialogOptions): Promise<{ canceled: boolean; filePath?: string }>
    open(options: OpenDialogOptions): Promise<{ canceled: boolean; filePaths: string[] }>
  }
}

interface PickerText {
  exportTitle: string
  exportButton: string
  importTitle: string
  importButton: string
  jsonFilter: string
  allFilter: string
}

const pickerText = (language: string): PickerText =>
  language === 'en'
    ? {
        exportTitle: 'Export settings',
        exportButton: 'Export',
        importTitle: 'Import settings',
        importButton: 'Choose',
        jsonFilter: 'Aster settings backup (*.json)',
        allFilter: 'All files'
      }
    : {
        exportTitle: '导出设置',
        exportButton: '导出',
        importTitle: '导入设置',
        importButton: '选择',
        jsonFilter: 'Aster 设置备份 (*.json)',
        allFilter: '所有文件'
      }

/** The real pickers and disk, narrowed to the two calls the controller makes. */
export const electronBackupIo = (
  options: SettingsBackupIpcOptions = {}
): SettingsBackupIo => {
  const pick = options.pick ?? {
    save: (dialogOptions: SaveDialogOptions) => dialog.showSaveDialog(dialogOptions),
    open: (dialogOptions: OpenDialogOptions) => dialog.showOpenDialog(dialogOptions)
  }
  return {
    ...(options.now === undefined ? {} : { now: options.now }),
    async saveText(text, suggestedName, language) {
      const copy = pickerText(language)
      const dialogOptions: SaveDialogOptions = {
        title: copy.exportTitle,
        buttonLabel: copy.exportButton,
        defaultPath: suggestedName,
        filters: [
          { name: copy.jsonFilter, extensions: ['json'] },
          { name: copy.allFilter, extensions: ['*'] }
        ]
      }
      const result = await pick.save(dialogOptions)
      if (result.canceled || result.filePath === undefined || result.filePath === '') return { status: 'cancelled' }
      try {
        await fs.writeFile(result.filePath, text, 'utf8')
      } catch {
        return { status: 'failed' }
      }
      return { status: 'saved' }
    },
    async openText(language) {
      const copy = pickerText(language)
      const dialogOptions: OpenDialogOptions = {
        title: copy.importTitle,
        buttonLabel: copy.importButton,
        properties: ['openFile'],
        filters: [
          { name: copy.jsonFilter, extensions: ['json'] },
          { name: copy.allFilter, extensions: ['*'] }
        ]
      }
      const picked = await pick.open(dialogOptions)
      const path = picked.canceled ? undefined : picked.filePaths[0]
      if (path === undefined) return { status: 'cancelled' }
      try {
        const info = await fs.stat(path)
        if (info.size > SETTINGS_BACKUP_MAX_BYTES) return { status: 'text', text: '', size: info.size }
        return { status: 'text', text: await fs.readFile(path, 'utf8'), size: info.size }
      } catch {
        return { status: 'failed' }
      }
    }
  }
}

export function registerSettingsBackupIpc(
  deps: SettingsBackupEffects,
  options: SettingsBackupIpcOptions = {}
): void {
  const controller = createSettingsBackupController(deps, electronBackupIo(options))
  handleIpc('aster:settings-backup:export', ['shell'], () => controller.exportNow())
  handleIpc('aster:settings-backup:preview', ['shell'], () => controller.previewNow())
  handleIpc('aster:settings-backup:apply', ['shell'], () => controller.applyNow())
  handleIpc('aster:settings-backup:undo', ['shell'], () => controller.undoNow())
}

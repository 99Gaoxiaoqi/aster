/**
 * Copy for Settings › General › Backup & Restore (#264). Kept outside `messages.ts` because that
 * catalog is frozen; the 34 key labels come from `shared/settings-backup.ts` so the preview dialog and
 * the file's whitelist read the same table.
 */
export type SettingsBackupLanguage = 'zh-CN' | 'en'

export interface SettingsBackupCopy {
  section: string
  hint: string
  exportButton: string
  importButton: string
  exporting: string
  reading: string
  exportedToast: (count: number) => string
  importTitle: string
  importIntro: (count: number) => string
  noChanges: string
  unchanged: (count: number) => string
  skippedTitle: (count: number) => string
  skipReason: Record<'secret' | 'unknown-key' | 'type-mismatch' | 'invalid-value', string>
  cancel: string
  close: string
  apply: (count: number) => string
  applying: string
  appliedToast: (count: number) => string
  undo: string
  undoToast: string
  undoneNote: string
  undoUnavailable: string
  error: Record<string, string>
  valueEmpty: string
  valueOn: string
  valueOff: string
  ariaPreview: string
  ariaChanges: string
  ariaSkipped: string
}

const zh: SettingsBackupCopy = {
  section: '设置备份',
  hint: '导出 34 项偏好（外观、语言、代理与模型地址等）。不包含 API 密钥、登录、扩展、书签和定时任务。',
  exportButton: '导出设置…',
  importButton: '导入设置…',
  exporting: '正在导出…',
  reading: '正在读取…',
  exportedToast: (count) => `已导出 ${count} 项设置`,
  importTitle: '导入设置',
  importIntro: (count) => `以下 ${count} 项会改变：`,
  noChanges: '文件里的设置和当前相同，没有需要应用的内容。',
  unchanged: (count) => `相同（不变）：${count} 项`,
  skippedTitle: (count) => `未导入 ${count} 项`,
  skipReason: {
    secret: '密钥类字段不导入',
    'unknown-key': '不在备份白名单内',
    'type-mismatch': '值的类型不对',
    'invalid-value': '值不可用'
  },
  cancel: '取消',
  close: '关闭',
  apply: (count) => `应用 ${count} 项更改`,
  applying: '正在应用…',
  appliedToast: (count) => `已导入 ${count} 项设置`,
  undo: '撤销',
  undoToast: '已撤销导入',
  undoneNote: '已撤销导入',
  undoUnavailable: '没有可撤销的导入',
  error: {
    'too-large': '文件超过 512 KB，无法导入。',
    'not-json': '这不是有效的 JSON 文件。',
    'not-aster-settings': '这不是 Aster 设置备份文件。',
    'unsupported-version': '备份文件的版本不受支持。',
    'missing-settings': '备份文件里没有设置内容。',
    'read-failed': '读取文件失败。',
    'write-failed': '写入文件失败。',
    'invalid-export': '无法生成设置备份。',
    'no-store': '设置尚未就绪，请稍后再试。',
    'nothing-to-import': '没有待导入的更改，请重新选择文件。',
    'undo-failed': '撤销失败，请再试一次。'
  },
  valueEmpty: '（空）',
  valueOn: '开',
  valueOff: '关',
  ariaPreview: '导入设置预览',
  ariaChanges: '将改变的设置',
  ariaSkipped: '未导入的项'
}

const en: SettingsBackupCopy = {
  section: 'Backup & Restore',
  hint: 'Export 34 preferences (appearance, language, proxy and model addresses, and more). API keys, sign-ins, extensions, bookmarks and scheduled tasks are never included.',
  exportButton: 'Export settings…',
  importButton: 'Import settings…',
  exporting: 'Exporting…',
  reading: 'Reading…',
  exportedToast: (count) => `Exported ${count} settings`,
  importTitle: 'Import settings',
  importIntro: (count) => `These ${count} settings will change:`,
  noChanges: 'Everything in this file already matches your settings.',
  unchanged: (count) => `Unchanged: ${count}`,
  skippedTitle: (count) => `Not imported: ${count}`,
  skipReason: {
    secret: 'Secret fields are never imported',
    'unknown-key': 'Not in the backup whitelist',
    'type-mismatch': 'Wrong value type',
    'invalid-value': 'Value not usable'
  },
  cancel: 'Cancel',
  close: 'Close',
  apply: (count) => `Apply ${count} change${count === 1 ? '' : 's'}`,
  applying: 'Applying…',
  appliedToast: (count) => `Imported ${count} settings`,
  undo: 'Undo',
  undoToast: 'Import undone',
  undoneNote: 'Import undone',
  undoUnavailable: 'Nothing to undo',
  error: {
    'too-large': 'The file is larger than 512 KB and cannot be imported.',
    'not-json': 'This is not a valid JSON file.',
    'not-aster-settings': 'This is not an Aster settings backup file.',
    'unsupported-version': 'This backup version is not supported.',
    'missing-settings': 'The backup file has no settings in it.',
    'read-failed': 'Could not read the file.',
    'write-failed': 'Could not write the file.',
    'invalid-export': 'Could not build the settings backup.',
    'no-store': 'Settings are not ready yet. Try again in a moment.',
    'nothing-to-import': 'There is no import waiting. Pick the file again.',
    'undo-failed': 'Could not undo the import. Try again.'
  },
  valueEmpty: '(empty)',
  valueOn: 'On',
  valueOff: 'Off',
  ariaPreview: 'Import settings preview',
  ariaChanges: 'Settings that will change',
  ariaSkipped: 'Items not imported'
}

export const settingsBackupCopy = (language: SettingsBackupLanguage = 'zh-CN'): SettingsBackupCopy =>
  language === 'en' ? en : zh

/**
 * Settings backup: the wire shape, the boundary constants and the human names of the 34 whitelisted
 * keys, in one place.
 *
 * The whitelist itself is NOT written here: it is `SETTINGS_RESET_KEYS` in `main/settings-reset.ts`,
 * used for both reset and backup so the two can never drift. This file only carries what both sides
 * of the wire need to agree on: the file format, the size cap, the undo window, the result unions and
 * the readable label table (the main process fills `label` in a preview, the renderer localises it by
 * key for the language on screen).
 */
export const SETTINGS_BACKUP_FORMAT = 'aster-settings'
export const SETTINGS_BACKUP_VERSION = 1
/** The whitelist is pinned: export refuses to write when the generated key set stops being these 34. */
export const SETTINGS_BACKUP_KEY_COUNT = 34
/** A backup is a few kilobytes; half a megabyte is already a file somebody edited by hand. */
export const SETTINGS_BACKUP_MAX_BYTES = 512 * 1024
/** How long the one-level undo snapshot (and its toast) stays available after an import. */
export const SETTINGS_BACKUP_UNDO_MS = 10_000
/** Named explicitly so the boundary is visible on the wire and in the write-time assertion. */
export const SETTINGS_BACKUP_SECRET_KEY = 'provider.apiKey'

export type SettingsBackupSkipReason = 'secret' | 'unknown-key' | 'type-mismatch' | 'invalid-value'

/** One whitelisted key whose stored value would change; `from`/`to` are the effective stored values. */
export interface SettingsBackupChange {
  key: string
  /** Readable name for this key (English fallback; the renderer localises by `key`). */
  label: string
  from: unknown
  to: unknown
}

export interface SettingsBackupSkip {
  key: string
  reason: SettingsBackupSkipReason
}

export interface SettingsBackupPreview {
  changes: SettingsBackupChange[]
  unchanged: number
  skipped: SettingsBackupSkip[]
}

export type SettingsBackupFileError =
  | 'too-large'
  | 'not-json'
  | 'not-aster-settings'
  | 'unsupported-version'
  | 'missing-settings'

export type SettingsBackupExportResult =
  | { status: 'cancelled' }
  | { status: 'exported'; count: number }
  | { status: 'error'; error: 'no-store' | 'write-failed' | 'invalid-export' }

export type SettingsBackupPreviewResult =
  | { status: 'cancelled' }
  | { status: 'ready'; preview: SettingsBackupPreview }
  | { status: 'error'; error: SettingsBackupFileError | 'no-store' | 'read-failed' }

export type SettingsBackupApplyResult =
  | { status: 'applied'; applied: number }
  | { status: 'error'; error: 'nothing-to-import' | 'no-store' }

export type SettingsBackupUndoResult =
  | { status: 'undone'; restored: number }
  | { status: 'error'; error: 'nothing-to-undo' | 'no-store' }

/** Both languages for each of the 34 whitelisted keys, keyed by the dotted setting key. */
export const SETTINGS_BACKUP_LABELS: Readonly<Record<string, { zh: string; en: string }>> = {
  'appearance.theme': { zh: '主题', en: 'Theme' },
  'appearance.themeColor': { zh: '主题色', en: 'Accent color' },
  'appearance.fontScale': { zh: '字体大小', en: 'Font size' },
  'appearance.newTabUrl': { zh: '新标签页', en: 'New tab page' },
  'appearance.homepageUrl': { zh: '主页', en: 'Homepage' },
  'appearance.agentPanelOpen': { zh: 'Agent 面板', en: 'Agent panel' },
  language: { zh: '界面语言', en: 'Language' },
  restoreSession: { zh: '恢复上次会话', en: 'Restore session' },
  'behaviour.sessionLayout': { zh: '会话布局', en: 'Session layout' },
  'behaviour.openLinksInQuickLook': { zh: '链接在速览中打开', en: 'Open links in Quick Look' },
  'behaviour.tidyTabTitles': { zh: '整理标签标题', en: 'Tidy tab titles' },
  'behaviour.tidyDownloadNames': { zh: '整理下载文件名', en: 'Tidy download names' },
  'behaviour.warnBeforeQuit': { zh: '退出前提醒', en: 'Warn before quitting' },
  'behaviour.cleanAfterMinutes': { zh: '空闲清理时间', en: 'Idle tab cleanup' },
  'behaviour.newWindowTarget': { zh: '新窗口打开位置', en: 'Where new windows open' },
  'proxy.mode': { zh: '代理模式', en: 'Proxy mode' },
  'proxy.protocol': { zh: '代理协议', en: 'Proxy protocol' },
  'proxy.host': { zh: '代理主机', en: 'Proxy host' },
  'proxy.port': { zh: '代理端口', en: 'Proxy port' },
  'proxy.pacUrl': { zh: 'PAC 地址', en: 'PAC URL' },
  'proxy.bypass': { zh: '跳过代理的主机', en: 'Proxy bypass hosts' },
  'proxy.webRtcPolicy': { zh: 'WebRTC 策略', en: 'WebRTC policy' },
  'provider.baseUrl': { zh: '模型服务地址', en: 'Model base URL' },
  'provider.model': { zh: '模型', en: 'Model' },
  'provider.protocol': { zh: '模型接口协议', en: 'Model protocol' },
  'provider.supportsImages': { zh: '模型支持图片', en: 'Model accepts images' },
  'agentModels.subagent': { zh: '子 agent 模型', en: 'Sub-agent model' },
  'agentModels.background': { zh: '后台工作模型', en: 'Background work model' },
  'agentModels.translate': { zh: '翻译模型', en: 'Translation model' },
  siteLearning: { zh: '站点学习', en: 'Site learning' },
  engineModels: { zh: '各引擎上次使用的模型', en: 'Last-used model per engine' },
  defaultEngine: { zh: '新对话默认引擎', en: 'Default engine for new chats' },
  agentTabLimit: { zh: 'Agent 标签页上限', en: 'Agent tab limit' },
  skillsMarketUrl: { zh: '技能市场地址', en: 'Skills market URL' }
}

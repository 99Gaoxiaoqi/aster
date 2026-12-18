export type SettingsB7Language = 'zh-CN' | 'en'

export interface SettingsB7Copy {
  signinsTitle: string
  extensionsTitle: string
  permissionsTitle: string
  scheduleBody: string
  repeatableBody: string
  routesPlaceholder: string
  routesFormat: string
}

const zh: SettingsB7Copy = {
  signinsTitle: '还没有登录记录',
  extensionsTitle: '还没有扩展',
  permissionsTitle: '还没有站点权限',
  scheduleBody: '保存一条任务后，它会按排期自动运行。',
  repeatableBody: '保存一条任务后，它会出现在这里，可随时手动运行。',
  routesPlaceholder: 'example.com -> external\nexample.org -> rewrite:https://new.example.org',
  routesFormat: '格式：匹配规则 -> external，或匹配规则 -> rewrite:目标；一行一条。'
}

const en: SettingsB7Copy = {
  signinsTitle: 'No sign-ins yet',
  extensionsTitle: 'No extensions yet',
  permissionsTitle: 'No site permissions yet',
  scheduleBody: 'Save a task and it will run on schedule.',
  repeatableBody: 'Save a task and it will appear here, ready to run by hand.',
  routesPlaceholder: 'example.com -> external\nexample.org -> rewrite:https://new.example.org',
  routesFormat: 'Format: pattern -> external, or pattern -> rewrite:target; one rule per line.'
}

export const settingsB7Copy = (language: SettingsB7Language = 'zh-CN'): SettingsB7Copy =>
  language === 'en' ? en : zh

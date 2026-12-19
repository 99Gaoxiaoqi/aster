/**
 * Copy for the adblock subscription rows and refresh state (#258). Kept outside `messages.ts`
 * because that catalog is frozen; the language comes from the same snapshot the rest of the
 * renderer uses.
 */
export type AdblockCopyLanguage = 'zh-CN' | 'en'

export interface AdblockCopy {
  /** Explains why the subscription checkboxes are disabled while ad blocking is off. */
  disabledHint: string
  /** Button label while a subscription refresh is in flight. */
  refreshing: string
  /** Per-row retry action after a failed refresh. */
  retry: string
  /** Per-row failure state when the previous copy is still serving. */
  rowFailed: string
  /** Summary sentence naming how many lists failed on the last refresh. */
  failureSummary: string
  /** Per-row last-updated line. */
  listUpdated: string
  /** Empty-state sentence under the site-exceptions heading. */
  exceptionsBody: string
}

const zh: AdblockCopy = {
  disabledHint: '开启广告拦截后可管理订阅列表',
  refreshing: '正在刷新…',
  retry: '重试',
  rowFailed: '上次刷新失败 · 仍在用旧副本',
  failureSummary: '{count} 个列表上次刷新失败',
  listUpdated: '更新于 {date}',
  exceptionsBody: '在广告拦截开启时，为站点添加例外，让它不再被拦截。'
}

const en: AdblockCopy = {
  disabledHint: 'Turn on ad blocking to manage subscription lists',
  refreshing: 'Refreshing…',
  retry: 'Retry',
  rowFailed: 'Last refresh failed · still using the previous copy',
  failureSummary: '{count} list(s) failed to refresh last time',
  listUpdated: 'Updated {date}',
  exceptionsBody: 'Add an exception for a site to let it through while ad blocking is on.'
}

export const adblockCopy = (language: AdblockCopyLanguage = 'zh-CN'): AdblockCopy =>
  language === 'en' ? en : zh

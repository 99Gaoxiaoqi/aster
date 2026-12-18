/**
 * Copy for the stability and memory surfaces: the crashed-page fallback, the main-process log card and
 * the idle-cleanup default note. Kept outside `messages.ts` because that catalog is frozen; every string
 * is selected by the same language snapshot the rest of the renderer uses.
 */
export type StabilityLanguage = 'zh-CN' | 'en'

const idleCleanupNote: Record<StabilityLanguage, string> = {
  'zh-CN': '默认开启：闲置 30 分钟后释放后台标签的内存；选「从不」可关闭。',
  en: 'On by default: background tabs release memory after 30 minutes idle; choose Never to turn it off.'
}

const crashPage: Record<StabilityLanguage, { title: string; detail: string; reload: string }> = {
  'zh-CN': {
    title: '页面已崩溃',
    detail: '这个页面意外停止了。重新加载即可恢复。',
    reload: '重新加载'
  },
  en: {
    title: 'This page crashed',
    detail: 'The page stopped unexpectedly. Reload to bring it back.',
    reload: 'Reload'
  }
}

const logs: Record<
  StabilityLanguage,
  { title: string; hint: string; refresh: string; empty: string; failed: string; path: string }
> = {
  'zh-CN': {
    title: '日志',
    hint: '主进程未捕获的异常和警告会写在这里，方便排查。',
    refresh: '刷新',
    empty: '还没有日志记录。',
    failed: '读取日志失败。',
    path: '日志文件'
  },
  en: {
    title: 'Logs',
    hint: 'Uncaught main-process errors and warnings are written here for troubleshooting.',
    refresh: 'Refresh',
    empty: 'No log entries yet.',
    failed: 'Could not read the log.',
    path: 'Log file'
  }
}

export const idleCleanupDefaultNote = (language: StabilityLanguage = 'zh-CN'): string =>
  idleCleanupNote[language]

export const crashPageCopy = (language: StabilityLanguage = 'zh-CN'): { title: string; detail: string; reload: string } =>
  crashPage[language]

export const logsCopy = (
  language: StabilityLanguage = 'zh-CN'
): { title: string; hint: string; refresh: string; empty: string; failed: string; path: string } => logs[language]

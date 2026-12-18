/**
 * Copy for the pages the main process generates: error, bookmarks, history, downloads, activity.
 *
 * These pages are outside the renderer's catalogues, and they are exactly where a half-translated app
 * looks worst: the browser is speaking on its own behalf about a failure. So the language is resolved
 * once, in main, from the same setting the renderer uses, and every generated page receives it.
 *
 * A plain object per language rather than a lookup function per string: the parity test can walk both
 * objects and fail on a missing key, which a function that only runs on one branch cannot.
 */
export type PageLanguage = 'zh-CN' | 'en'

export type PageErrorKind = 'dns' | 'offline' | 'refused' | 'timeout' | 'certificate' | 'blocked' | 'other'

interface ErrorCopy {
  readonly kind: Record<PageErrorKind, string>
  readonly title: Record<PageErrorKind, string>
  /** `{host}` is replaced after escaping. */
  readonly body: Record<PageErrorKind, string>
  readonly address: string
  readonly retry: string
  /** Explicit, click-only continuation after a certificate warning. */
  readonly continueAnyway: string
  readonly newTab: string
  readonly code: string
}

export interface PageCopy {
  readonly htmlLang: string
  readonly locale: string
  readonly error: ErrorCopy
  readonly bookmarks: {
    readonly title: string
    readonly searchLabel: string
    readonly search: string
    readonly count: string
    readonly emptyMatch: string
    readonly emptyNone: string
    readonly seeAll: string
    readonly remove: string
    readonly removeLabel: string
    readonly suspect: string
    readonly noticeRemoved: string
    readonly noticeNotFound: string
  }
  readonly downloads: {
    readonly title: string
    readonly count: string
    readonly clear: string
    readonly empty: string
    readonly noticeCleared: string
    readonly noticeRevealed: string
    readonly noticeMissing: string
    readonly noticeCancelled: string
    readonly noticeEnded: string
    readonly noticeGone: string
    readonly noticeForgotten: string
    readonly noticeOpened: string
    readonly noticeOpenFailed: string
    readonly done: string
    readonly failed: string
    readonly interrupted: string
    readonly cancelled: string
    readonly running: string
    readonly openFile: string
    readonly reveal: string
    readonly cancel: string
    readonly remove: string
    readonly removeLabel: string
    readonly mediaHeading: string
    readonly mediaVideo: string
    readonly mediaStream: string
    readonly mediaBest: string
    readonly mediaAudio: string
    readonly mediaDrm: string
    readonly mediaStarted: string
    readonly mediaFailed: string
  }
  readonly activity: {
    readonly title: string
    readonly all: string
    readonly queryPlaceholder: string
    readonly clear: string
    readonly emptyMatch: string
    readonly emptyNone: string
    readonly seeAll: string
    readonly today: string
    readonly yesterday: string
    readonly monthDay: string
    readonly filtered: string
    readonly hidden: string
    readonly count: string
    readonly tool: string
    readonly navigate: string
    readonly permission: string
    readonly download: string
    readonly noticeCleared: string
    readonly overview: string
    readonly threads: string
    readonly notes: string
    readonly log: string
    readonly overviewEmpty: string
    readonly threadsEmpty: string
    readonly notesEmpty: string
    readonly pending: string
    readonly summarizeNow: string
    readonly summarizeStarted: string
    readonly waiting: string
    readonly failedBlock: string
    readonly summaryFailed: string
    readonly tryAgain: string
    readonly openModelSettings: string
    readonly exclude: string
    readonly excludedNotice: string
    readonly retryNotice: string
    readonly statusDone: string
    readonly statusOngoing: string
    readonly statusAbandoned: string
    readonly statusShelved: string
    readonly notesCount: string
    readonly threadsCount: string
    readonly pagesCount: string
    readonly observerWorking: string
    readonly observerQueued: string
    readonly olderHidden: string
    readonly siteJobs: string
    readonly jobRecon: string
    readonly jobCommand: string
    readonly jobVerify: string
  }
  readonly unknown: {
    readonly title: string
    readonly heading: string
    readonly newTab: string
    readonly history: string
  }
  readonly history: {
    readonly library: string
    readonly title: string
    readonly searchPlaceholder: string
    readonly search: string
    readonly clear: string
    readonly confirmClear: string
    readonly newTab: string
    readonly summary: string
    readonly removeQuestion: string
    readonly confirmRemove: string
    readonly cancel: string
    readonly empty: string
    readonly imported: string
    readonly remove: string
    readonly deleted: string
    readonly notFound: string
    readonly cleared: string
    readonly pending: string
    readonly recentlyCleaned: string
    readonly cleanedHint: string
    readonly restore: string
    readonly removeCleaned: string
    readonly clearCleaned: string
    readonly confirmClearCleaned: string
    readonly cleanedEmpty: string
    readonly cleanedRemoved: string
    readonly cleanedCleared: string
  }
  readonly recall: {
    readonly title: string
    readonly summary: string
    readonly model: string
    readonly local: string
    readonly empty: string
    readonly newTab: string
    readonly openHistory: string
  }
  readonly translate: {
    readonly title: string
    readonly summary: string
    readonly hint: string
    readonly result: string
    readonly source: string
    readonly pending: string
    readonly empty: string
    readonly retry: string
    readonly already: string
    readonly noProvider: string
    readonly failed: string
    readonly noAnswer: string
    /** `{index}` and `{total}` are replaced. */
    readonly chunkFailed: string
    readonly fallback: string
    readonly expired: string
    /** `{length}` and `{max}` are replaced. */
    readonly tooLong: string
    readonly selectText: string
  }
}

const zh: PageCopy = {
  htmlLang: 'zh-CN',
  locale: 'zh-CN',
  error: {
    kind: {
      dns: '域名解析失败',
      offline: '网络未连接',
      refused: '连接被拒绝',
      timeout: '连接超时',
      certificate: '证书有问题',
      blocked: '请求被拦截',
      other: '加载失败'
    },
    title: {
      dns: '找不到这个网站',
      offline: '网络没有连接',
      refused: '连接被拒绝',
      timeout: '连接超时',
      certificate: '连接不安全',
      blocked: '页面被拦截',
      other: '无法打开这个页面'
    },
    body: {
      dns: '无法解析 {host} 的地址。检查网址是否拼写正确，或换一个网络再试。',
      offline: '这台设备当前没有网络。连接 Wi-Fi 或有线网络后重试。',
      refused: '网站拒绝了连接。它可能已经关闭，或不允许来自这里的访问。',
      timeout: '服务器在时限内没有回应。稍等片刻再试。',
      certificate: '这个网站的安全证书有问题，因此没有继续加载。不要在这里输入密码或支付信息。',
      blocked: '请求在到达网站之前被拦住了，可能来自网络策略、端口限制或扩展。',
      other: '浏览器在加载时遇到了错误。可以重试，或回到地址栏检查网址。'
    },
    address: '地址',
    retry: '重试',
    continueAnyway: '仍然继续访问（仅本次运行）',
    newTab: '打开新标签页',
    code: '错误代码'
  },
  bookmarks: {
    title: '书签',
    searchLabel: '搜索书签',
    search: '搜索',
    count: '{count} 条书签',
    emptyMatch: '没有匹配的书签。',
    emptyNone: '还没有书签。按 Ctrl+D 把当前页面存到这里。',
    seeAll: '看全部',
    remove: '移除',
    removeLabel: '移除书签',
    suspect: '（疑似编码异常）',
    noticeRemoved: '已移除这条书签。',
    noticeNotFound: '没有找到这条书签。'
  },
  downloads: {
    title: '下载',
    count: '{count} 条',
    clear: '清空列表',
    empty: '还没有下载。打开一个文件的链接就会出现在这里。',
    noticeCleared: '列表已清空',
    noticeRevealed: '已在文件夹中定位',
    noticeMissing: '这个文件已经不在那个位置了',
    noticeCancelled: '已取消下载',
    noticeEnded: '这个下载已经结束了',
    noticeGone: '那条记录已经不在了',
    noticeForgotten: '已从列表移除',
    noticeOpened: '已打开文件',
    noticeOpenFailed: '打不开这个文件：{detail}',
    done: '已完成',
    failed: '失败',
    interrupted: '已中断',
    cancelled: '已取消',
    running: '进行中',
    openFile: '打开文件',
    reveal: '打开所在文件夹',
    cancel: '取消',
    remove: '从列表移除',
    removeLabel: '从列表移除',
    mediaHeading: '页面中的媒体',
    mediaVideo: '视频',
    mediaStream: '流媒体',
    mediaBest: '最佳',
    mediaAudio: '仅音频',
    mediaDrm: '受 DRM 保护',
    mediaStarted: '已开始下载媒体',
    mediaFailed: '无法开始下载：{detail}'
  },
  activity: {
    title: '活动记录',
    all: '全部',
    queryPlaceholder: '搜标签或地址',
    clear: '清空记录',
    emptyMatch: '没有符合条件的记录。',
    emptyNone: '还没有活动记录。打开页面或让 Agent 干活之后，这里会开始记事。',
    seeAll: '看全部',
    today: '今天',
    yesterday: '昨天',
    monthDay: '{month}月{day}日',
    filtered: '（筛选后）',
    hidden: '记录里还有 {count} 条没显示',
    count: '{count} 条',
    tool: '工具',
    navigate: '导航',
    permission: '权限',
    download: '下载',
    noticeCleared: '记录已清空',
    overview: '概览',
    threads: '线程',
    notes: '摘要',
    log: '操作',
    overviewEmpty: '最近还没有可以汇总的浏览记录。',
    threadsEmpty: '还没有成形的线程。一段浏览积累到足够注意力后，这里会出现它的去向。',
    notesEmpty: '还没有摘要。后台模型整理完一段活动后，这里会有一句话说明它在做什么。',
    pending: '待整理 · {pages} 个页面',
    summarizeNow: '立即整理',
    summarizeStarted: '已开始整理这一段活动',
    waiting: '等待整理',
    failedBlock: '整理失败',
    summaryFailed: '摘要没能生成：',
    tryAgain: '重试',
    openModelSettings: '打开模型设置',
    exclude: '不再记录此站',
    excludedNotice: '已排除 {site}，之后的记录不再包含它',
    retryNotice: '已把失败的整理重新排队',
    statusDone: '完成',
    statusOngoing: '进行中',
    statusAbandoned: '搁置',
    statusShelved: '暂放',
    notesCount: '{count} 条笔记',
    threadsCount: '{count} 个线程',
    pagesCount: '{count} 个页面',
    observerWorking: '正在整理…',
    observerQueued: '{count} 段等待整理',
    olderHidden: '还有更早的记录没有显示',
    siteJobs: '站点学习任务',
    jobRecon: '探测接口',
    jobCommand: '做成命令',
    jobVerify: '再核实'
  },
  unknown: {
    title: '未知页面',
    heading: '这个内部地址不存在',
    newTab: '打开新标签页',
    history: '查看历史记录'
  },
  history: {
    library: 'Aster 资料库',
    title: '历史记录',
    searchPlaceholder: '搜索标题和地址',
    search: '搜索',
    clear: '清空',
    confirmClear: '确认清空全部',
    newTab: '新标签页',
    summary: '{notice}本机保存了 {total} 条记录，当前显示 {shown} 条。',
    removeQuestion: '移除「{title}」？',
    confirmRemove: '确认移除',
    cancel: '取消',
    empty: '还没有本地记录，或者没有匹配的记录。',
    imported: '导入',
    remove: '移除',
    deleted: '已移除这条记录。',
    notFound: '没有找到这条记录。',
    cleared: '本地历史已清空。',
    pending: '要清空全部历史吗？',
    recentlyCleaned: '最近清理',
    cleanedHint: '清理标签页时关闭的页面会保留 30 天。',
    restore: '恢复',
    removeCleaned: '移除',
    clearCleaned: '清空',
    confirmClearCleaned: '确认清空最近清理',
    cleanedEmpty: '没有最近清理的标签页。',
    cleanedRemoved: '已移除。',
    cleanedCleared: '最近清理已清空。'
  },
  recall: {
    title: '在看过中找',
    summary: '在你看过的记录中找到 {shown} 条，查询是「{query}」。',
    model: '已把查询换成更可能出现在标题里的词。',
    local: '模型没有及时回答，先按原词找到这些；结果一样是你看过的页面。',
    empty: '没有找到你看过的相关页面。',
    newTab: '打开新标签页',
    openHistory: '查看全部历史'
  },
  translate: {
    title: '翻译',
    summary: '用当前配置的模型翻译，不额外联网服务。',
    hint: '模型可在 设置 › Agent › 模型 里单独为翻译指定；默认跟随对话。',
    result: '译文',
    source: '原文',
    pending: '正在翻译…',
    empty: '没有可翻译的内容。',
    retry: '重试',
    already: '这段文字已经是中文，不需要翻译。',
    noProvider: '还没有配置模型：先在 设置 › Agent 里填好服务地址和密钥。',
    failed: '翻译失败',
    noAnswer: '模型没有返回译文。',
    chunkFailed: '第 {index}/{total} 段没有译文。',
    fallback: '配置的翻译模型没有成功，已改用对话模型。',
    expired: '这一页的内容已经回收了：重新点一次「翻译整页」。',
    tooLong: '选中的文字太长（{length} 字），最多 {max} 字。',
    selectText: '先选中一段文字。'
  }
}

const en: PageCopy = {
  htmlLang: 'en',
  locale: 'en-US',
  error: {
    kind: {
      dns: 'DNS lookup failed',
      offline: 'Not connected',
      refused: 'Connection refused',
      timeout: 'Timed out',
      certificate: 'Certificate problem',
      blocked: 'Request blocked',
      other: 'Load failed'
    },
    title: {
      dns: 'This site cannot be found',
      offline: 'No network connection',
      refused: 'The connection was refused',
      timeout: 'The connection timed out',
      certificate: 'This connection is not secure',
      blocked: 'The page was blocked',
      other: 'This page could not be opened'
    },
    body: {
      dns: 'The address for {host} could not be resolved. Check the spelling, or try another network.',
      offline: 'This device has no network right now. Connect to Wi-Fi or a wired network and try again.',
      refused: 'The site refused the connection. It may be closed, or may not accept visits from here.',
      timeout: 'The server did not answer in time. Wait a moment and try again.',
      certificate: 'This site has a certificate problem, so the page was not loaded. Do not type passwords or payment details here.',
      blocked: 'The request was stopped before it reached the site - a network policy, a port limit or an extension may be responsible.',
      other: 'The browser hit an error while loading. Try again, or check the address in the address bar.'
    },
    address: 'Address',
    retry: 'Try again',
    continueAnyway: 'Continue anyway (this run only)',
    newTab: 'Open a new tab',
    code: 'Error code'
  },
  bookmarks: {
    title: 'Bookmarks',
    searchLabel: 'Search bookmarks',
    search: 'Search',
    count: '{count} bookmarks',
    emptyMatch: 'No bookmarks match.',
    emptyNone: 'No bookmarks yet. Press Ctrl+D on a page to save it here.',
    seeAll: 'See all',
    remove: 'Remove',
    removeLabel: 'Remove bookmark',
    suspect: ' (possible encoding damage)',
    noticeRemoved: 'That bookmark was removed.',
    noticeNotFound: 'That bookmark was not found.'
  },
  downloads: {
    title: 'Downloads',
    count: '{count} items',
    clear: 'Clear list',
    empty: 'No downloads yet. Open a link to a file and it will appear here.',
    noticeCleared: 'The list was cleared',
    noticeRevealed: 'Shown in its folder',
    noticeMissing: 'That file is no longer there',
    noticeCancelled: 'Download cancelled',
    noticeEnded: 'That download has already ended',
    noticeGone: 'That record is no longer there',
    noticeForgotten: 'Removed from the list',
    noticeOpened: 'The file was opened',
    noticeOpenFailed: 'Could not open the file: {detail}',
    done: 'Done',
    failed: 'Failed',
    interrupted: 'Interrupted',
    cancelled: 'Cancelled',
    running: 'In progress',
    openFile: 'Open file',
    reveal: 'Show in folder',
    cancel: 'Cancel',
    remove: 'Remove from list',
    removeLabel: 'Remove from list',
    mediaHeading: 'Media on pages',
    mediaVideo: 'Video',
    mediaStream: 'Stream',
    mediaBest: 'Best',
    mediaAudio: 'Audio only',
    mediaDrm: 'Protected by DRM',
    mediaStarted: 'Media download started',
    mediaFailed: 'Could not start the download: {detail}'
  },
  activity: {
    title: 'Activity',
    all: 'All',
    queryPlaceholder: 'Search labels or addresses',
    clear: 'Clear log',
    emptyMatch: 'No entries match.',
    emptyNone: 'No activity yet. Open pages or let the agent work and the log will start here.',
    seeAll: 'See all',
    today: 'Today',
    yesterday: 'Yesterday',
    monthDay: '{month}/{day}',
    filtered: ' (filtered)',
    hidden: '{count} more entries are not shown',
    count: '{count} entries',
    tool: 'Tool',
    navigate: 'Navigation',
    permission: 'Permission',
    download: 'Download',
    noticeCleared: 'The log was cleared',
    overview: 'Overview',
    threads: 'Threads',
    notes: 'Notes',
    log: 'Log',
    overviewEmpty: 'Nothing recent to summarise yet.',
    threadsEmpty: 'No threads yet. When a stretch of browsing earns enough attention, where it was heading shows up here.',
    notesEmpty: 'No notes yet. After the background model reads a block of activity, a sentence about it appears here.',
    pending: 'Waiting to be read · {pages} pages',
    summarizeNow: 'Summarise now',
    summarizeStarted: 'Started reading this stretch of activity',
    waiting: 'Waiting',
    failedBlock: 'Write-up failed',
    summaryFailed: 'The summary could not be written: ',
    tryAgain: 'Try again',
    openModelSettings: 'Open model settings',
    exclude: 'Stop recording this site',
    excludedNotice: '{site} will no longer be recorded',
    retryNotice: 'The failed write-ups were put back in the queue',
    statusDone: 'Done',
    statusOngoing: 'Ongoing',
    statusAbandoned: 'Abandoned',
    statusShelved: 'Set aside',
    notesCount: '{count} notes',
    threadsCount: '{count} threads',
    pagesCount: '{count} pages',
    observerWorking: 'Reading…',
    observerQueued: '{count} blocks waiting',
    olderHidden: 'Older activity is not shown',
    siteJobs: 'Site learning jobs',
    jobRecon: 'Find endpoints',
    jobCommand: 'Make a command',
    jobVerify: 'Check again'
  },
  unknown: {
    title: 'Unknown page',
    heading: 'This internal address does not exist',
    newTab: 'Open a new tab',
    history: 'View history'
  },
  history: {
    library: 'Aster library',
    title: 'History',
    searchPlaceholder: 'Search titles and addresses',
    search: 'Search',
    clear: 'Clear',
    confirmClear: 'Confirm clear all',
    newTab: 'New tab',
    summary: '{notice}{total} visits are saved on this device; {shown} are shown.',
    removeQuestion: 'Remove “{title}”?',
    confirmRemove: 'Confirm remove',
    cancel: 'Cancel',
    empty: 'No local history yet, or nothing matches.',
    imported: 'Imported',
    remove: 'Remove',
    deleted: 'That visit was removed.',
    notFound: 'That visit was not found.',
    cleared: 'Local history was cleared.',
    pending: 'Clear all history?',
    recentlyCleaned: 'Recently cleaned',
    cleanedHint: 'Tabs closed by Clear stay here for 30 days.',
    restore: 'Restore',
    removeCleaned: 'Remove',
    clearCleaned: 'Clear',
    confirmClearCleaned: 'Confirm clear recently cleaned',
    cleanedEmpty: 'No recently cleaned tabs.',
    cleanedRemoved: 'Removed.',
    cleanedCleared: 'Recently cleaned was cleared.'
  },
  recall: {
    title: 'Find in what you’ve seen',
    summary: 'Found {shown} pages you have visited for “{query}”.',
    model: 'The query was widened with words likely to appear in a title.',
    local: 'The model did not answer in time, so these are matches for your words; every one is a page you visited.',
    empty: 'Nothing you have visited matches.',
    newTab: 'Open a new tab',
    openHistory: 'View all history'
  },
  translate: {
    title: 'Translation',
    summary: 'Translated with the model already configured; no extra service is contacted.',
    hint: 'Translation can use its own model under Settings › Agent › Models; by default it follows the conversation.',
    result: 'Translation',
    source: 'Original',
    pending: 'Translating…',
    empty: 'There is nothing to translate.',
    retry: 'Try again',
    already: 'This text is already in English.',
    noProvider: 'No model is configured yet. Set the service address and key under Settings › Agent first.',
    failed: 'Translation failed',
    noAnswer: 'The model returned no translation.',
    chunkFailed: 'Part {index}/{total} came back with no translation.',
    fallback: 'The configured translation model did not answer, so the conversation model was used.',
    expired: 'This page’s content has been released. Choose “Translate page” again.',
    tooLong: 'The selection is too long ({length} characters); the limit is {max}.',
    selectText: 'Select some text first.'
  }
}

export const pageCopy = (lang: PageLanguage): PageCopy => (lang === 'en' ? en : zh)

/** `system` follows the operating system; anything unrecognised falls back to the source language. */
export const resolvePageLanguage = (setting: string, systemLocale: string): PageLanguage => {
  if (setting === 'en') return 'en'
  if (setting === 'zh-CN') return 'zh-CN'
  return systemLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

/** `{name}` replacement for copy strings. Values are expected to be escaped by the caller. */
export const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name]
    return value === undefined ? whole : String(value)
  })

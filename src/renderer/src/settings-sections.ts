/**
 * The settings search's decisions, kept out of the component so they can be exercised without a
 * window: which panes a search leaves, which one opens, and which row inside it the search found.
 *
 * The first version matched only the nine pane labels and their word bags, so "代理" or "深色" - both
 * real rows on the page - found nothing. A settings search that cannot find a row is a search that
 * only works when you already know which pane the row lives in. The index below names every row in
 * both languages (label, hint and the words its controls offer), and the pane search is the union of
 * the pane's own words and its rows. Ranking lets the pane whose curated words match ("下载" in
 * Browsing) beat a row that merely mentions the word ("下载" as a shortcut in Keys), while a pane
 * whose row label matches still wins over another pane that only mentions the word in a hint.
 */

import { ACTIONS } from '../../shared/actions'
import { en as enCN, zhCN } from './messages'

export interface SettingsSectionMeta {
  readonly id: string
}

/** One row of a pane: what it is called, what it explains, and the words its controls carry. */
export interface SettingsRowSpec {
  readonly pane: string
  readonly id: string
  /** The row's own label in each language. Both are searched and either can find the row in the DOM. */
  readonly zh: string
  readonly en: string
  /** The hint or tooltip beside the label, when the row has one. */
  readonly zhHint?: string
  readonly enHint?: string
  /** Option labels, synonyms and control values that should find this row. */
  readonly zhWords?: string
  readonly enWords?: string
}

type RowSeed = {
  pane: string
  id: string
  zh: string
  en: string
  zhHint?: string
  enHint?: string
  zhWords?: string
  enWords?: string
}

/** A row whose label and hint are catalog keys: both languages are read from the catalogs, never copied. */
const rowKey = (
  pane: string,
  id: string,
  labelKey: string,
  hintKey?: string,
  zhWords?: string,
  enWords?: string
): RowSeed => ({
  pane,
  id,
  zh: zhCN[labelKey] ?? labelKey,
  en: enCN[labelKey] ?? labelKey,
  ...(hintKey === undefined ? {} : { zhHint: zhCN[hintKey] ?? '', enHint: enCN[hintKey] ?? '' }),
  ...(zhWords === undefined ? {} : { zhWords }),
  ...(enWords === undefined ? {} : { enWords })
})

/** A row whose copy lives outside the catalog (inline bilingual strings or a copy table). */
const rowRaw = (
  pane: string,
  id: string,
  zh: string,
  en: string,
  zhHint?: string,
  enHint?: string,
  zhWords?: string,
  enWords?: string
): RowSeed => ({
  pane,
  id,
  zh,
  en,
  ...(zhHint === undefined ? {} : { zhHint }),
  ...(enHint === undefined ? {} : { enHint }),
  ...(zhWords === undefined ? {} : { zhWords }),
  ...(enWords === undefined ? {} : { enWords })
})

/**
 * The keyboard rows come from the same action table the shortcuts pane draws, so a new action is
 * searchable the day it gets a shortcut instead of the day someone remembers this file.
 */
const keyRows = (): RowSeed[] =>
  ACTIONS.filter((action) => action.accelerator !== null).map((action) => {
    const words = `${(action.keywords ?? []).join(' ')} ${action.accelerator ?? ''}`.trim()
    return rowRaw('keys', `keys.${action.id}`, action.label.zh, action.label.en, undefined, undefined, words, words)
  })

/** Every row the nine panes render, in pane order. Dynamic rows (shortcuts, tasks, extensions, sign-ins, profiles) are represented by the labels and controls they draw. */
export const SETTINGS_ROWS: readonly SettingsRowSpec[] = [
  // ---- general (常规) -------------------------------------------------------------------------
  rowKey('general', 'general.theme', 'settings.theme', 'settings.themeHint',
    '外观 配色 深浅 模式 深色 浅色 暗色 夜间 跟随系统 主题',
    'appearance theme colour color dark light mode follow system'),
  rowKey('general', 'general.themeColor', 'settings.themeColor', 'settings.themeColorHint',
    '颜色 配色 强调色 主题色 天蓝 薰衣草 薄荷',
    'colour color accent theme colour sky lavender mint'),
  rowKey('general', 'general.language', 'settings.language', 'settings.languageHint',
    '界面语言 语言 中文 英文 跟随系统',
    'language chinese english follow system interface'),
  rowKey('general', 'general.fontScale', 'settings.fontScale', 'settings.fontScaleHint',
    '字体 文字大小 字号 缩放 界面文字 80% 90% 100% 110% 120% 130% 140%',
    'font fonts text size zoom scale interface text 80% 90% 100% 110% 120% 130% 140%'),
  rowKey('general', 'general.newTab', 'settings.newTab', 'settings.newTabHint',
    '新标签页 新建标签 启动页 地址 内置新标签页',
    'new tab start page address built-in'),
  rowKey('general', 'general.homepage', 'settings.homepage', undefined,
    '主页 首页 起始页 新标签页',
    'homepage home start page new tab'),
  rowKey('general', 'general.agentPanel', 'settings.agentPanel', 'settings.agentPanelHint',
    'Agent 面板 面板 侧栏 启动',
    'agent panel panel sidebar startup'),
  rowKey('general', 'general.defaultBrowser', 'defaultBrowser.title', undefined,
    '默认浏览器 默认 系统设置 浏览器',
    'default browser system settings default'),
  rowKey('general', 'general.update', 'update.title', undefined,
    '版本 更新 升级 检查更新 当前版本 更新源',
    'version update upgrade check feed'),
  rowKey('general', 'general.update.version', 'update.version', 'update.currentHint',
    '当前版本 版本号 版本',
    'current version version'),
  rowKey('general', 'general.update.feed', 'update.feed', 'update.feedHint',
    '更新源 更新地址 检查更新',
    'update feed check url'),
  rowKey('general', 'general.import', 'import.section', 'import.sectionBody',
    '导入 从其他浏览器导入 浏览器 书签 历史 Cookie 标签页 扩展 导入所选内容 预览数量',
    'import browser bookmarks history cookies tabs extensions data'),
  rowKey('general', 'general.import.categories', 'import.categories', undefined,
    '导入内容 书签 历史 Cookie 标签页 扩展 配置文件',
    'what to import bookmarks history cookies tabs extensions profiles'),
  rowRaw('general', 'general.backup', '设置备份', 'Backup & Restore', undefined, undefined,
    '设置备份 备份 导出 导出设置 导入设置 恢复 撤销',
    'settings backup export import restore undo'),

  // ---- browsing (浏览) -----------------------------------------------------------------------
  rowKey('browsing', 'browsing.quickLookLinks', 'behaviour.quickLookLinks', 'behaviour.quickLookLinksHint',
    '速览 链接 浮层 预览 点击链接',
    'quick look link preview card'),
  rowKey('browsing', 'browsing.tidyTitles', 'behaviour.tidyTitles', 'behaviour.tidyTitlesHint',
    '标签 标题 未读计数 站点后缀 整理',
    'tab titles unread count suffix tidy'),
  rowKey('browsing', 'browsing.tidyDownloads', 'behaviour.tidyDownloads', 'behaviour.tidyDownloadsHint',
    '下载 文件名 下载名 整理下载',
    'download filename downloads tidy'),
  rowKey('browsing', 'browsing.warnQuit', 'behaviour.warnQuit', 'behaviour.warnQuitHint',
    '退出 提醒 长按 退出前提醒',
    'quit warn exit hold'),
  rowKey('browsing', 'browsing.idleCleanup', 'behaviour.idleCleanup', 'behaviour.idleCleanupHint',
    '空闲 清理 后台标签 内存 不清理 30 分钟 1 小时 3 小时',
    'idle tabs cleanup clean memory never minutes hours'),
  rowKey('browsing', 'browsing.newWindowTarget', 'behaviour.newWindowTarget', 'behaviour.newWindowTargetHint',
    '弹窗 新窗口 链接 小窗口 当前窗口的新标签页 target=_blank window.open',
    'popup new window link little window tab target=_blank window.open'),
  rowKey('browsing', 'browsing.routes', 'behaviour.routes', 'behaviour.routesHint',
    '链接 路由 规则 重定向 改写 external rewrite',
    'link routes rules redirect rewrite external'),
  rowRaw('browsing', 'browsing.logs', '日志', 'Logs',
    '主进程未捕获的异常和警告会写在这里，方便排查。',
    'Uncaught main-process errors and warnings are written here for troubleshooting.',
    '日志 日志文件 记录 错误 异常 排查 刷新',
    'logs log file errors warnings troubleshooting refresh'),
  rowRaw('browsing', 'browsing.proxy', '代理', 'Proxy',
    '代理适用于浏览器、网页和 agent 的网络请求。',
    'Applies to browser pages and the agent network requests.',
    '代理 代理服务器 模式 协议 主机 端口 固定代理 PAC 跳过 跟随系统 直连',
    'proxy server mode protocol host port fixed pac bypass system direct'),
  rowRaw('browsing', 'browsing.proxy.mode', '模式', 'Mode', undefined, undefined,
    '模式 代理模式 跟随系统 直连 固定代理 PAC',
    'mode proxy mode use system direct fixed proxy pac'),
  rowRaw('browsing', 'browsing.proxy.protocol', '协议', 'Protocol', undefined, undefined,
    '协议 代理协议 HTTP HTTPS SOCKS',
    'protocol proxy protocol http https socks'),
  rowRaw('browsing', 'browsing.proxy.host', '主机', 'Host', undefined, undefined,
    '主机 代理主机 地址',
    'host proxy host address'),
  rowRaw('browsing', 'browsing.proxy.port', '端口', 'Port', undefined, undefined,
    '端口 代理端口',
    'port proxy port'),
  rowRaw('browsing', 'browsing.proxy.pac', 'PAC 地址', 'PAC URL', undefined, undefined,
    'PAC 地址 PAC URL 自动代理',
    'pac url pac address auto proxy'),
  rowRaw('browsing', 'browsing.proxy.bypass', '跳过以下主机', 'Bypass hosts', undefined, undefined,
    '跳过以下主机 代理跳过列表 绕过 例外',
    'bypass hosts proxy bypass skip'),
  rowKey('browsing', 'browsing.hiddenSites', 'settings.hiddenSites', 'settings.hiddenSitesEmpty',
    '选择工具条 划词 站点 恢复 已关闭',
    'selection toolbar hidden sites restore'),

  // ---- agent (智能体) ------------------------------------------------------------------------
  rowKey('agent', 'agent.provider', 'settings.agentSection', 'provider.intro',
    'Agent 模型 供应商 接口 地址 密钥 协议 内置引擎',
    'agent model provider base url api key protocol'),
  rowKey('agent', 'agent.provider.baseUrl', 'provider.baseUrl', 'provider.baseUrlHint',
    '基础地址 接口地址 地址 端点 url',
    'base url endpoint address'),
  rowKey('agent', 'agent.provider.protocol', 'provider.protocol', undefined,
    '协议 OpenAI Chat Completions Anthropic Messages',
    'protocol openai chat completions anthropic messages'),
  rowKey('agent', 'agent.provider.model', 'provider.model', undefined,
    '模型 模型名',
    'model model id'),
  rowKey('agent', 'agent.provider.supportsImages', 'provider.supportsImages', 'provider.supportsImagesHint',
    '图片 截图 视觉 模型支持图片',
    'images vision screenshots model accepts images'),
  rowKey('agent', 'agent.provider.apiKey', 'provider.apiKey', 'provider.keyHint',
    '密钥 api key 工具调用',
    'api key secret token tool calling'),
  rowKey('agent', 'agent.engines', 'settings.enginesTitle', 'settings.enginesIntro',
    '引擎 命令行 内置 默认实现 直连实现 Claude Code Codex 使用',
    'engines command-line built-in default direct claude code codex use'),
  rowKey('agent', 'agent.engines.recheck', 'settings.enginesRecheck', 'settings.enginesRecheckHint',
    '重新检测 检测 引擎',
    'look again recheck check engines'),
  rowKey('agent', 'agent.models', 'settings.agentModelsTitle', 'settings.agentModelsIntro',
    '模型分配 子 agent 后台工作 翻译 跟随对话',
    'model assignments sub-agent background translation follow'),
  rowKey('agent', 'agent.models.subagent', 'settings.agentModelsSubagent', undefined,
    '子 agent 子代理', 'sub-agent subagent'),
  rowKey('agent', 'agent.models.background', 'settings.agentModelsBackground', undefined,
    '后台工作 活动笔记 保存技能 站点学习', 'background work activity notes skills site learning'),
  rowKey('agent', 'agent.models.translate', 'settings.agentModelsTranslate', undefined,
    '翻译', 'translation translate'),
  rowKey('agent', 'agent.models.siteLearning', 'settings.siteLearning', 'settings.siteLearningHint',
    '站点学习 技能笔记 后台', 'site learning skill notes'),
  rowKey('agent', 'agent.search', 'settings.searchTitle', 'settings.searchIntro',
    '网页搜索 搜索 搜索服务 web_search fetch_page',
    'web search search service web_search fetch_page'),
  rowKey('agent', 'agent.search.provider', 'settings.searchProvider', undefined,
    '搜索服务 DeepSeek Perplexity', 'search service deepseek perplexity'),
  rowKey('agent', 'agent.search.key', 'settings.searchKey', undefined,
    'API 密钥 密钥 保存密钥 移除密钥', 'api key key save key remove key'),
  rowKey('agent', 'agent.mcp', 'mcp.title', 'mcp.intro',
    '外部工具 MCP 服务 工具 本地命令 http mcp.json',
    'external tools mcp server tools command url mcp.json'),
  rowKey('agent', 'agent.mcp.reload', 'mcp.reload', undefined,
    '重新加载 MCP 外部工具', 'reload mcp external tools'),

  // ---- profiles (配置文件) -------------------------------------------------------------------
  rowKey('profiles', 'profiles.list', 'profiles.section', 'profiles.hint',
    '配置文件 用户配置 空间 新建配置文件 改名 删除 默认',
    'profiles profile spaces new profile rename delete default'),
  rowKey('profiles', 'profiles.create', 'profiles.create', undefined,
    '新建配置文件 新建 配置文件名称',
    'new profile create profile name'),
  rowRaw('profiles', 'profiles.rename', '改名', 'Rename', undefined, undefined,
    '改名 重命名 配置文件', 'rename profile'),
  rowRaw('profiles', 'profiles.delete', '删除', 'Delete', undefined, undefined,
    '删除 配置文件', 'delete profile'),
  rowKey('profiles', 'profiles.remote', 'remote.section', 'remote.hint',
    '远程访问 远程 手机 隧道 公网链接 密钥 会话',
    'remote access remote phone tunnel public link key sessions'),
  rowKey('profiles', 'profiles.remote.enable', 'remote.enable', undefined,
    '启用远程访问 远程访问 开关',
    'enable remote access remote access'),
  rowKey('profiles', 'profiles.remote.profile', 'remote.profile', 'remote.profileHint',
    '配置文件 远端 配置文件选择',
    'profile remote profile'),
  rowKey('profiles', 'profiles.remote.publicUrl', 'remote.publicUrl', undefined,
    '公网链接 公网地址 链接',
    'public link public url'),
  rowKey('profiles', 'profiles.remote.localUrl', 'remote.localUrl', undefined,
    '本机地址 本地地址',
    'address on this computer local url'),
  rowRaw('profiles', 'profiles.remote.keys', '设备密钥', 'Device keys',
    '每台设备用一把自己的密钥；吊销其中一把只断开那台设备，其他设备照常工作。',
    'Each device uses its own key; revoking one ends only that device and leaves the others working.',
    '密钥 设备密钥 更换密钥 添加密钥 吊销 重置所有密钥 显示 隐藏 复制 密钥名称',
    'key keys device keys new key add key revoke reset all keys show hide copy key name'),
  rowKey('profiles', 'profiles.remote.snippet', 'remote.snippet', 'remote.snippetHint',
    '配置 Claude Code MCP client JSON 复制 Claude Code 命令 复制通用 JSON',
    'setup claude code mcp client json copy command snippet'),
  rowRaw('profiles', 'profiles.remote.sessions', '远端会话', 'Remote sessions', undefined, undefined,
    '远端会话 个远端会话 会话 断开所有远端 停止',
    'remote sessions disconnect all stop'),
  rowKey('profiles', 'profiles.remote.tunnel', 'remote.tunnel', undefined,
    '隧道 快速链接 命名隧道 公网主机名 隧道 token',
    'tunnel quick link named tunnel public hostname tunnel token'),
  rowKey('profiles', 'profiles.remote.hostname', 'remote.hostname', undefined,
    '公网主机名 主机名 主机', 'public hostname hostname host'),
  rowKey('profiles', 'profiles.remote.token', 'remote.token', undefined,
    '隧道 token token', 'tunnel token token'),
  rowKey('profiles', 'profiles.remote.autoOff', 'remote.autoOffLabel', undefined,
    '自动关闭 无使用 不自动关闭 1 小时 8 小时 24 小时 72 小时',
    'turn off after auto off hours never'),
  rowKey('profiles', 'profiles.remote.save', 'remote.save', undefined,
    '保存 远程访问', 'save remote'),

  // ---- privacy (隐私) ------------------------------------------------------------------------
  rowKey('privacy', 'privacy.adblock', 'adblock.section', 'adblock.off',
    '广告 广告拦截 拦截 启用广告拦截 关闭',
    'adblock ad blocking block ads enable'),
  rowKey('privacy', 'privacy.adblock.lists', 'adblock.lists', undefined,
    '订阅列表 规则 刷新列表 EasyList EasyPrivacy EasyList China 列表',
    'subscriptions lists refresh easylist easylist china easyprivacy rules'),
  rowKey('privacy', 'privacy.adblock.exceptions', 'adblock.addException', 'adblock.sitePlaceholder',
    '例外 加入例外 允许 站点 移除 还没有站点例外',
    'exception add exception allowlist site remove'),
  rowKey('privacy', 'privacy.permissions', 'permission.section', 'permission.empty',
    '站点权限 权限 授权 记住 撤销 发送 发布 提交表单 支付 删除 上传 运行命令',
    'site permissions permission revoke send post submit pay delete upload run'),
  rowKey('privacy', 'privacy.clear', 'clear.title', 'clear.intro',
    '清除 浏览数据 清除浏览数据 清除选中的 数据',
    'clear browsing data clear selected'),
  rowKey('privacy', 'privacy.clear.history', 'clear.history.title', 'clear.history.cost',
    '浏览历史 历史 地址栏', 'browsing history history'),
  rowKey('privacy', 'privacy.clear.activity', 'clear.activity.title', 'clear.activity.cost',
    '活动记录 活动', 'activity record activity'),
  rowKey('privacy', 'privacy.clear.cookies', 'clear.cookies.title', 'clear.cookies.cost',
    'Cookie 站点数据 登录', 'cookies site data sign in'),
  rowKey('privacy', 'privacy.clear.cache', 'clear.cache.title', 'clear.cache.cost',
    '缓存 缓存文件 网页', 'cache cache files'),
  rowKey('privacy', 'privacy.clear.run', 'clear.confirmButton', undefined,
    '清除选中的 清除 确认清除', 'clear selected clear'),

  // ---- signins (登录) ------------------------------------------------------------------------
  rowKey('signins', 'signins.section', 'signins.section', 'signins.hint',
    '登录 登录状态 站点登录 站点 账号 Cookie 凭证 续期 到期',
    'sign-ins sign in login sites account cookies renew expire'),
  rowKey('signins', 'signins.check', 'signins.checkAll', undefined,
    '立即检查 检查 登录状态', 'check now check sign-ins'),
  rowKey('signins', 'signins.rows', 'signins.renew', undefined,
    '续期 立即续期 打开 移除 已登录 即将过期 已退出 未知 最后确认 到期',
    'renew open remove signed in expiring signed out unknown last checked ends'),

  // ---- extensions (扩展) ---------------------------------------------------------------------
  rowKey('extensions', 'extensions.section', 'extension.section', undefined,
    '扩展 插件 追加组件 已启用 已关闭 固定 取消固定 选项 重新加载 移除',
    'extensions plugins add-ons enabled disabled pin unpin options reload remove'),
  rowKey('extensions', 'extensions.loadUnpacked', 'extension.loadUnpacked', undefined,
    '加载未打包扩展 加载 未打包 解压',
    'load unpacked unpacked extension'),
  rowKey('extensions', 'extensions.installFile', 'extension.installFile', undefined,
    '从文件安装 crx zip 安装扩展',
    'install from file crx zip install extension'),
  rowKey('extensions', 'extensions.rows', 'extension.pin', undefined,
    '固定到工具栏 取消固定 选项 重新加载 移除 启用 关闭 扩展',
    'pin to the toolbar unpin options reload remove enable disable extension'),

  // ---- schedule (计划) -----------------------------------------------------------------------
  rowKey('schedule', 'schedule.tasks', 'schedule.section', 'schedule.hint',
    '计划 定时 定时任务 添加 删除 任务',
    'scheduled tasks schedule plans add delete tasks'),
  rowKey('schedule', 'schedule.add', 'schedule.add', undefined,
    '添加 定时任务', 'add scheduled task'),
  rowRaw('schedule', 'schedule.repeatable', '重复任务', 'Repeatable tasks',
    '保存一条任务，按排期自动重跑，也可以随时手动运行。',
    'Save a task to rerun on a schedule, or run it by hand at any time.',
    '重复任务 保存任务 任务名称 任务内容 排期 每天 9:00 立即运行 删除 重复',
    'repeatable tasks save task task name prompt schedule run now delete repeating'),
  rowRaw('schedule', 'schedule.repeatable.save', '保存任务', 'Save task', undefined, undefined,
    '保存任务 重复任务', 'save task repeatable'),
  rowKey('schedule', 'schedule.skills', 'settings.skillsOpenPage', 'settings.skillsOpenPageHint',
    '计划 计划页 打开计划页 录制 编辑 市场',
    'plans plan page open plan page recording editing marketplace'),

  // ---- keys (快捷键) -------------------------------------------------------------------------
  rowKey('keys', 'keys.title', 'keys.title', 'keys.hint',
    '快捷键 按键 键盘 绑定 冲突 恢复默认',
    'keyboard shortcuts keys bindings collisions reset'),
  rowKey('keys', 'keys.reset', 'keys.reset', undefined,
    '恢复默认 重置 快捷键', 'reset to default reset shortcuts'),
  ...keyRows()
]

const normalize = (text: string): string => text.toLocaleLowerCase()

/** How well one row answers the query: label first, then deliberate words, then the hint text. */
const scoreRow = (row: SettingsRowSpec, needle: string): number => {
  let best = 0
  const consider = (text: string | undefined, weight: number): void => {
    if (text === undefined || text === '') return
    const value = normalize(text)
    if (!value.includes(needle)) return
    const score = value === needle ? weight + 30 : weight
    if (score > best) best = score
  }
  consider(row.zh, 100)
  consider(row.en, 100)
  consider(row.zhWords, 60)
  consider(row.enWords, 60)
  consider(row.zhHint, 40)
  consider(row.enHint, 40)
  return best
}

export interface SettingsRowHit {
  readonly row: SettingsRowSpec
  readonly score: number
}

/**
 * Rows matching a query, best first. Both languages are searched regardless of the interface
 * language: someone running the Chinese interface may still type "proxy", and the reverse.
 */
export const matchSettingsRows = (rows: readonly SettingsRowSpec[], query: string): readonly SettingsRowHit[] => {
  const needle = normalize(query.trim())
  if (needle === '') return []
  const hits: Array<{ row: SettingsRowSpec; score: number; index: number }> = []
  rows.forEach((row, index) => {
    const score = scoreRow(row, needle)
    if (score > 0) hits.push({ row, score, index })
  })
  hits.sort((left, right) => right.score - left.score || left.index - right.index)
  return hits.map(({ row, score }) => ({ row, score }))
}

/** One pane's search result: the rows that matched and how strongly the pane answers the query. */
export interface SettingsSectionHit<S extends SettingsSectionMeta> {
  readonly section: S
  readonly hits: readonly SettingsRowHit[]
  readonly liveHits: number
  readonly score: number
}

/**
 * Panes matching a query, in the order they were declared. A pane matches when its own label/words
 * match, when one of its indexed rows matches, or when a row observed in the live DOM matches (the
 * dynamic rows a static table cannot know: a profile's name, an extension's title, a current value).
 */
export const searchSettingsSections = <S extends SettingsSectionMeta>(
  sections: readonly S[],
  query: string,
  textOf: (section: S) => string,
  rows: readonly SettingsRowSpec[] = SETTINGS_ROWS,
  liveTextOf?: (section: S) => readonly string[]
): readonly SettingsSectionHit<S>[] => {
  const needle = normalize(query.trim())
  if (needle === '') {
    return sections.map((section) => ({ section, hits: [], liveHits: 0, score: 0 }))
  }
  const results: SettingsSectionHit<S>[] = []
  for (const section of sections) {
    const paneText = normalize(textOf(section))
    const paneScore = paneText.includes(needle) ? 140 : 0
    const hits = matchSettingsRows(
      rows.filter((row) => row.pane === section.id),
      query
    )
    const live = liveTextOf === undefined ? [] : liveTextOf(section)
    const liveHits = live.filter((text) => normalize(text).includes(needle)).length
    if (paneScore === 0 && hits.length === 0 && liveHits === 0) continue
    const rowScore = hits[0]?.score ?? 0
    const liveScore = liveHits > 0 ? 50 : 0
    const score = Math.max(paneScore, rowScore, liveScore) + Math.min(hits.length + liveHits, 5)
    results.push({ section, hits, liveHits, score })
  }
  return results
}

/**
 * Which pane is shown: the pane the person pinned by clicking it, otherwise the chosen pane while it
 * is at least as good an answer as the best one, otherwise the best-scoring pane (first in declaration
 * order on a tie), or null when nothing matched.
 *
 * The score check is what keeps "下载" opening Browsing (its own word bag says so) even though the
 * Keys pane also has a row called 下载: the chosen pane only stays when it answers the query as well
 * as the best pane does. Once the person clicks a result, that choice wins for as long as the query
 * stands.
 */
export const resolveBestSettingsSection = <S extends SettingsSectionMeta>(
  shown: readonly SettingsSectionHit<S>[],
  chosen: string,
  pinned: string | null
): string | null => {
  if (pinned !== null && shown.some((hit) => hit.section.id === pinned)) return pinned
  let best = shown[0]
  if (best === undefined) return null
  for (const hit of shown) if (hit.score > best.score) best = hit
  const chosenHit = shown.find((hit) => hit.section.id === chosen)
  if (chosenHit !== undefined && chosenHit.score >= best.score) return chosen
  return best.section.id
}

/**
 * Panes matching a query. `textOf` is every word the caller wants searched for one pane, already in
 * the interface's language: its label and the catalog key that lists what the pane holds, so "keys"
 * finds 快捷键 and "快捷键" finds it too. An empty query leaves the list as it is.
 *
 * Kept as the pane-only filter it always was; the settings surface now ranks with
 * `searchSettingsSections`, which adds the row index.
 */
export const matchSettingsSections = <S extends SettingsSectionMeta>(
  sections: readonly S[],
  query: string,
  textOf: (section: S) => string
): readonly S[] => {
  const needle = query.trim().toLocaleLowerCase()
  if (needle === '') return sections
  return sections.filter((section) => textOf(section).toLocaleLowerCase().includes(needle))
}

/**
 * Which pane is shown: the chosen one when the search left it, otherwise the first that is left,
 * or null when nothing is.
 *
 * The alternative - keeping the chosen pane regardless of the filter - shows a pane while the list
 * beside it says it is not there, and the person has no way to tell which of the two is lying.
 */
export const resolveSettingsSection = <S extends SettingsSectionMeta>(
  shown: readonly S[],
  chosen: string
): string | null =>
  shown.some((section) => section.id === chosen) ? chosen : (shown[0]?.id ?? null)

/**
 * The one table that says what the app can do.
 *
 * Three surfaces read this file and none of them may grow a private copy of it:
 *
 *   the application menu      label + accelerator, so the menu and the key are the same fact
 *   the command palette       label + keywords, so you can find an action by typing it
 *   the context menu          scope, so a tab's menu is not a page's menu
 *
 * A fourth surface - the keyboard - is the reason this file exists at all. Before it there was no
 * keyboard path: 34 IPC channels and not one of them reachable without a mouse.
 *
 * Kept as plain data with no imports: the main process, the renderer and the tests all read it,
 * and a module with no dependencies is the only kind that can be read from all three.
 */

export type ActionScope = 'app' | 'tab' | 'page' | 'group'

/** A piece of copy that exists in both languages, so "only Chinese was written" cannot compile. */
export interface Bilingual {
  readonly zh: string
  readonly en: string
}

/** The language a label is read in. The same two values the catalogs carry. */
export type LabelLanguage = 'zh-CN' | 'en'

export const translated = (text: Bilingual, language: LabelLanguage): string =>
  language === 'en' ? text.en : text.zh

/** One action's label, in the language the window is drawn in. */
export const actionLabel = (action: AppAction, language: LabelLanguage): string =>
  translated(action.label, language)

/**
 * `id` is the contract. It is also the IPC channel name with the `aster:` prefix removed, so
 * "the action exists" and "something handles it" are checkable against each other rather than
 * asserted in prose. `tests/action-table.test.ts` holds that assertion.
 */
export type ActionId =
  | 'window:new'
  | 'window:minimize'
  | 'window:maximize'
  | 'window:fullscreen'
  | 'window:close'
  | 'app:quit'
  | 'tabs:create'
  | 'tabs:newPrivate'
  | 'tabs:close'
  | 'tabs:closeOthers'
  | 'tabs:toggleMute'
  | 'tabs:reopen'
  | 'tabs:next'
  | 'tabs:previous'
  | 'tabs:activate'
  | 'tabs:navigate'
  | 'tabs:back'
  | 'tabs:forward'
  | 'tabs:reload'
  | 'tabs:stop'
  | 'history:open'
  | 'agent:toggle'
  | 'tabs:takeOver'
  | 'tabs:handBack'
  | 'tabs:split'
  | 'tabs:pin'
  | 'tabs:unpin'
  | 'tabs:moveToGroup'
  | 'tabs:groupNew'
  | 'groups:rename'
  | 'groups:recolor'
  | 'groups:dissolve'
  | 'palette:open'
  | 'find:open'
  | 'zoom:in'
  | 'zoom:out'
  | 'zoom:reset'
  | 'page:print'
  | 'page:viewSource'
  | 'page:devTools'
  | 'page:reader'
  | 'page:translateSelection'
  | 'page:translatePage'
  | 'page:translateOriginal'
  | 'page:translateSite'
  | 'bookmarks:add'
  | 'bookmarks:open'
  | 'downloads:open'
  | 'activity:open'
  | 'settings:open'
  | 'skills:open'
  | 'skills:record'

export interface AppAction {
  id: ActionId
  /**
   * Shown in the menus and the palette, in both languages.
   *
   * Two fields rather than one catalog key: the main process builds a native menu from this table and has no
   * translator, and the three surfaces that read a label must not each re-list the actions. A key would mean
   * threading `t` into main; a `{ zh, en }` pair keeps the fact in one place and makes the English text a
   * compile error when it is missing rather than a marker on somebody else's screen.
   */
  label: Bilingual
  /** Electron accelerator, or null when the action has no key of its own. */
  accelerator: string | null
  /**
   * Where the action makes sense. `app` actions never appear in a tab's context menu;
   * `tab` actions need a tab to act on and are disabled when there is none.
   */
  scope: ActionScope
  /** Extra words the palette matches on, so "新建" and "new" both find the same row. */
  keywords?: string[]
}

export const ACTIONS: readonly AppAction[] = [
  // --- window ------------------------------------------------------------------------------
  { id: 'window:new', label: { zh: '新窗口', en: 'New window' }, accelerator: 'CmdOrCtrl+N', scope: 'app', keywords: ['new', 'window', '窗口'] },
  { id: 'window:minimize', label: { zh: '最小化', en: 'Minimize' }, accelerator: null, scope: 'app' },
  { id: 'window:maximize', label: { zh: '最大化 / 还原', en: 'Maximize / Restore' }, accelerator: null, scope: 'app' },
  {
    id: 'window:fullscreen',
    label: { zh: '全屏 / 退出全屏', en: 'Full screen / Exit full screen' },
    accelerator: 'F11',
    scope: 'app',
    keywords: ['fullscreen', 'full screen', '全屏']
  },
  { id: 'window:close', label: { zh: '关闭窗口', en: 'Close window' }, accelerator: 'Alt+F4', scope: 'app' },
  {
    id: 'app:quit',
    label: { zh: '退出 Aster', en: 'Quit Aster' },
    accelerator: 'CmdOrCtrl+Q',
    scope: 'app',
    keywords: ['quit', 'exit', '退出']
  },

  // --- tabs ---------------------------------------------------------------------------------
  { id: 'tabs:create', label: { zh: '新标签页', en: 'New tab' }, accelerator: 'CmdOrCtrl+T', scope: 'app', keywords: ['new', 'tab'] },
  {
    id: 'tabs:newPrivate',
    label: { zh: '新建隐私窗口', en: 'New private window' },
    accelerator: 'CmdOrCtrl+Shift+N',
    scope: 'app',
    keywords: ['private', 'incognito', '隐私', '无痕']
  },
  { id: 'tabs:close', label: { zh: '关闭标签页', en: 'Close tab' }, accelerator: 'CmdOrCtrl+W', scope: 'tab', keywords: ['close', 'tab'] },
  {
    id: 'tabs:closeOthers',
    label: { zh: '关闭其他标签', en: 'Close other tabs' },
    accelerator: null,
    scope: 'tab',
    keywords: ['close', 'others', 'clear', '关闭', '其他']
  },
  { id: 'tabs:toggleMute', label: { zh: '静音这个标签', en: 'Mute this tab' }, accelerator: null, scope: 'tab', keywords: ['mute', 'silence', '声音'] },
  { id: 'tabs:reopen', label: { zh: '重新打开标签页', en: 'Reopen tab' }, accelerator: 'CmdOrCtrl+Shift+T', scope: 'app', keywords: ['reopen', 'undo'] },
  { id: 'tabs:next', label: { zh: '下一个标签页', en: 'Next tab' }, accelerator: 'Ctrl+Tab', scope: 'app', keywords: ['next', 'tab'] },
  { id: 'tabs:previous', label: { zh: '上一个标签页', en: 'Previous tab' }, accelerator: 'Ctrl+Shift+Tab', scope: 'app', keywords: ['previous', 'tab'] },
  { id: 'tabs:activate', label: { zh: '切换到该标签页', en: 'Switch to this tab' }, accelerator: null, scope: 'tab' },
  { id: 'tabs:navigate', label: { zh: '聚焦地址栏', en: 'Focus address bar' }, accelerator: 'CmdOrCtrl+L', scope: 'app', keywords: ['address', 'location', 'url'] },
  { id: 'tabs:back', label: { zh: '后退', en: 'Back' }, accelerator: 'Alt+Left', scope: 'tab', keywords: ['back'] },
  { id: 'tabs:forward', label: { zh: '前进', en: 'Forward' }, accelerator: 'Alt+Right', scope: 'tab', keywords: ['forward'] },
  { id: 'tabs:reload', label: { zh: '刷新', en: 'Reload' }, accelerator: 'CmdOrCtrl+R', scope: 'tab', keywords: ['reload', 'refresh'] },
  { id: 'tabs:stop', label: { zh: '停止加载', en: 'Stop loading' }, accelerator: 'Esc', scope: 'tab', keywords: ['stop'] },
  { id: 'tabs:pin', label: { zh: '固定标签页', en: 'Pin tab' }, accelerator: null, scope: 'tab', keywords: ['pin', '固定', 'pinned'] },
  { id: 'tabs:unpin', label: { zh: '取消固定', en: 'Unpin tab' }, accelerator: null, scope: 'tab', keywords: ['unpin', '取消固定'] },
  { id: 'tabs:moveToGroup', label: { zh: '移动到分组', en: 'Move to group' }, accelerator: null, scope: 'tab', keywords: ['group', 'move', '分组', '移动'] },
  { id: 'tabs:groupNew', label: { zh: '新建标签分组', en: 'New tab group' }, accelerator: null, scope: 'app', keywords: ['group', 'new', '分组', '新建'] },
  { id: 'groups:rename', label: { zh: '重命名分组', en: 'Rename group' }, accelerator: null, scope: 'group', keywords: ['rename', 'group', '重命名'] },
  { id: 'groups:recolor', label: { zh: '更改分组颜色', en: 'Change group colour' }, accelerator: null, scope: 'group', keywords: ['color', 'colour', 'group', '颜色'] },
  { id: 'groups:dissolve', label: { zh: '解散分组', en: 'Ungroup' }, accelerator: null, scope: 'group', keywords: ['dissolve', 'group', '解散'] },

  // --- places -------------------------------------------------------------------------------
  { id: 'history:open', label: { zh: '历史记录', en: 'History' }, accelerator: 'CmdOrCtrl+H', scope: 'app', keywords: ['history'] },
  { id: 'find:open', label: { zh: '在页面中查找', en: 'Find in page' }, accelerator: 'CmdOrCtrl+F', scope: 'page', keywords: ['find', 'search'] },
  {
    id: 'zoom:in',
    label: { zh: '放大页面', en: 'Zoom in' },
    accelerator: 'CmdOrCtrl+=',
    scope: 'page',
    keywords: ['zoom', 'bigger', '放大']
  },
  {
    id: 'zoom:out',
    label: { zh: '缩小页面', en: 'Zoom out' },
    accelerator: 'CmdOrCtrl+-',
    scope: 'page',
    keywords: ['zoom', 'smaller', '缩小']
  },
  {
    id: 'zoom:reset',
    label: { zh: '恢复页面缩放', en: 'Reset zoom' },
    accelerator: 'CmdOrCtrl+0',
    scope: 'page',
    keywords: ['zoom', 'reset', '缩放']
  },
  { id: 'page:print', label: { zh: '打印页面', en: 'Print page' }, accelerator: 'CmdOrCtrl+P', scope: 'page', keywords: ['print'] },
  { id: 'page:viewSource', label: { zh: '查看页面源码', en: 'View page source' }, accelerator: 'CmdOrCtrl+U', scope: 'page', keywords: ['source'] },
  { id: 'page:translatePage', label: { zh: '翻译整页', en: 'Translate page' }, accelerator: null, scope: 'page', keywords: ['translate', 'page', '整页'] },
  { id: 'page:translateOriginal', label: { zh: '显示原文', en: 'Show original' }, accelerator: null, scope: 'page', keywords: ['translate', 'original', '原文'] },
  { id: 'page:translateSite', label: { zh: '此站自动翻译开关', en: 'Auto-translate this site' }, accelerator: null, scope: 'page', keywords: ['translate', 'site', '站点'] },
  { id: 'page:translateSelection', label: { zh: '翻译选中文字', en: 'Translate selection' }, accelerator: null, scope: 'page', keywords: ['translate'] },
  { id: 'page:reader', label: { zh: '阅读模式', en: 'Reader mode' }, accelerator: null, scope: 'page', keywords: ['reader', 'article', 'readability', '正文'] },
  { id: 'page:devTools', label: { zh: '开发者工具', en: 'Developer tools' }, accelerator: 'F12', scope: 'page', keywords: ['devtools', 'inspector'] },
  { id: 'bookmarks:add', label: { zh: '收藏此页', en: 'Bookmark this page' }, accelerator: 'CmdOrCtrl+D', scope: 'page', keywords: ['bookmark', 'favorite'] },
  { id: 'activity:open', label: { zh: '活动记录', en: 'Activity' }, accelerator: 'CmdOrCtrl+Shift+A', scope: 'app', keywords: ['activity', 'log'] },
  { id: 'downloads:open', label: { zh: '下载', en: 'Downloads' }, accelerator: 'CmdOrCtrl+J', scope: 'app', keywords: ['downloads'] },
  { id: 'bookmarks:open', label: { zh: '书签', en: 'Bookmarks' }, accelerator: 'CmdOrCtrl+Shift+O', scope: 'app', keywords: ['bookmarks'] },
  { id: 'palette:open', label: { zh: '命令面板', en: 'Command palette' }, accelerator: 'CmdOrCtrl+K', scope: 'app', keywords: ['palette', 'command'] },
  { id: 'settings:open', label: { zh: '设置', en: 'Settings' }, accelerator: 'CmdOrCtrl+,', scope: 'app', keywords: ['settings', 'preferences'] },
  {
    id: 'skills:open',
    label: { zh: '技能页', en: 'Skills' },
    accelerator: null,
    scope: 'app',
    keywords: ['skills', 'skill', '技能', '录制', '市场']
  },
  {
    id: 'skills:record',
    label: { zh: '录制技能…', en: 'Record a skill…' },
    accelerator: null,
    scope: 'app',
    keywords: ['record', 'skill', '录制', '技能']
  },

  // --- agent --------------------------------------------------------------------------------
  { id: 'agent:toggle', label: { zh: '显示 / 隐藏 Agent 面板', en: 'Show / hide Agent panel' }, accelerator: 'CmdOrCtrl+E', scope: 'app', keywords: ['agent', 'panel'] },
  { id: 'tabs:split', label: { zh: '分屏显示当前标签', en: 'Split this tab' }, accelerator: 'CmdOrCtrl+\\', scope: 'tab', keywords: ['split', 'pane'] },
  // The direction is the one `browser-manager` implements: takeOverTab() makes the page the user's
  // (agent=false), handBackTab() gives it back to the agent. The old labels said the opposite, so the
  // palette and the menus named the other action's effect.
  { id: 'tabs:takeOver', label: { zh: '由我接管此页', en: 'Take over this page' }, accelerator: 'CmdOrCtrl+.', scope: 'tab', keywords: ['takeover', 'agent', '接管', '我的'] },
  { id: 'tabs:handBack', label: { zh: '交还给 Agent', en: 'Hand back to Agent' }, accelerator: 'CmdOrCtrl+Shift+.', scope: 'tab', keywords: ['handback', 'agent', '交还'] }
]

const byId = new Map(ACTIONS.map((action) => [action.id, action]))

export const actionById = (id: ActionId): AppAction | undefined => byId.get(id)

/** Actions a given surface may offer. `page` actions are for the page's own context menu. */
export const actionsForScope = (scope: ActionScope | 'all' = 'all'): AppAction[] =>
  scope === 'all' ? [...ACTIONS] : ACTIONS.filter((action) => action.scope === scope || action.scope === 'app')

/** Every accelerator in the table, so a test can prove two actions never claim the same key. */
export const accelerators = (): Array<{ id: ActionId; accelerator: string }> =>
  ACTIONS.flatMap((action) => (action.accelerator ? [{ id: action.id, accelerator: action.accelerator }] : []))

/**
 * Palette matching, kept here rather than in the component so it can be tested without a DOM.
 * Substring on the label and every keyword, case-insensitive; an empty query matches everything.
 */
export const matchActions = (query: string, source: readonly AppAction[] = ACTIONS): AppAction[] => {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...source]
  return source.filter((action) =>
    [action.label.zh, action.label.en, ...(action.keywords ?? [])].some((word) =>
      word.toLowerCase().includes(needle)
    )
  )
}

/**
 * Actions with no `ipcMain.handle` behind them, and why.
 *
 * The test below fails on an action that is neither a real channel nor in this table, and it also
 * fails on an entry here that has since grown a channel - a registry that is allowed to go stale
 * stops being a registry. The reason column is the point: "renderer-only" is a decision, and a
 * decision without a reason is how the two copies of a fact drift apart.
 */
export const RENDERER_ONLY: ReadonlyArray<{ id: ActionId; reason: string }> = [
  { id: 'tabs:split', reason: 'the split is a layout the browser manager owns; the renderer asks for it and reads back the id' },
  { id: 'tabs:toggleMute', reason: 'one channel carries the desired state, because the button toggles and main cannot read the renderer menu' },
  { id: 'tabs:reopen', reason: 'the closed-tab stack lives in the renderer store; reopening never crosses the bridge' },
  { id: 'tabs:next', reason: 'cycling activates an existing tab through tabs:activate; no new channel' },
  { id: 'tabs:previous', reason: 'cycling backwards is the same renderer path as forwards; no new channel' },
  { id: 'history:open', reason: 'opens a tab at aster://history through tabs:create' },
  { id: 'skills:open', reason: 'opens the skills page as a tab at aster://skills through tabs:create, or activates the one already there' },
  { id: 'agent:toggle', reason: 'shows or hides a renderer panel; the panel owns its own visibility' },
  { id: 'palette:open', reason: 'the palette is a renderer surface, not an IPC endpoint' },
  { id: 'find:open', reason: 'the find bar is a renderer surface; the search itself runs in the page, not across the bridge' },
  // `aster:zoom:step` already exists and carries the direction as its argument; the three ids differ
  // only in what they pass it (and reset has its own channel). The id `zoom:reset` maps to a real
  // channel of the same name, so it is NOT listed here - see `channelFor`. The reasons cite the
  // channel as `zoom:step` without the `aster:` prefix, because the citation gate prepends it;
  // writing the prefixed form made it scan as `aster:aster:zoom`, which is how the gate tells you.
  { id: 'zoom:in', reason: 'one channel carries the direction; zoom:step(1) is the same call the palette already makes' },
  { id: 'zoom:out', reason: 'one channel carries the direction; zoom:step(-1) is the same call the palette already makes' },
  { id: 'settings:open', reason: 'the settings surface is renderer-side; the values it edits go through settings:*' },
  { id: 'page:print', reason: 'all three page commands share one channel; the command name is the argument, not the address' },
  { id: 'page:viewSource', reason: 'same single channel as the print command, one argument further along' },
  { id: 'page:translateSelection', reason: 'reads the selection in main and opens the result as a tab; the renderer never sees the text' },
  { id: 'page:devTools', reason: 'same single channel as the print command, one argument further along' },
  // Pinning and grouping are renderer gestures whose state lives in main; the row names the desired
  // state, and the one handler for pins plus the move channel are what actually change it.
  { id: 'tabs:pin', reason: 'the menu row and the palette ask for one desired state; the tab list redraws from the push that follows' },
  { id: 'tabs:unpin', reason: 'the same handler as pin with the opposite boolean; a second channel would be a second spelling of one fact' },
  { id: 'tabs:moveToGroup', reason: 'the tab menu cannot draw submenus, so the row opens a renderer picker and the chosen picker row performs the move' },
  { id: 'tabs:groupNew', reason: 'creating a group starts as an inline form in the sidebar; nothing crosses the bridge until the form is submitted' },
  { id: 'groups:rename', reason: 'the group header opens an inline editor, and the editor writes the finished name through the groups channel' },
  { id: 'groups:recolor', reason: 'the header opens a swatch row; the chosen swatch is written through the groups channel with no channel per colour' },
  { id: 'groups:dissolve', reason: 'dissolving asks nothing after the menu row is chosen, so the dispatcher calls the groups channel directly' }
]

/** The IPC channel an action ends up on, or null when it stays in the renderer. */
export const channelFor = (id: ActionId): string | null =>
  RENDERER_ONLY.some((entry) => entry.id === id) ? null : `aster:${id}`
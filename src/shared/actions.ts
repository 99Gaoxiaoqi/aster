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
  | 'page:translateSuppress'
  | 'page:translateSiteAlways'
  | 'page:translateSiteNever'
  | 'bookmarks:add'
  | 'bookmarks:open'
  | 'downloads:open'
  | 'activity:open'
  | 'settings:open'
  | 'skills:record'

export interface AppAction {
  id: ActionId
  /** Shown in the menu and the palette. Chinese: the app's own language. */
  label: string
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
  { id: 'window:new', label: '新窗口', accelerator: 'CmdOrCtrl+N', scope: 'app', keywords: ['new', 'window', '窗口'] },
  { id: 'window:minimize', label: '最小化', accelerator: null, scope: 'app' },
  { id: 'window:maximize', label: '最大化 / 还原', accelerator: null, scope: 'app' },
  {
    id: 'window:fullscreen',
    label: '全屏 / 退出全屏',
    accelerator: 'F11',
    scope: 'app',
    keywords: ['fullscreen', 'full screen', '全屏']
  },
  { id: 'window:close', label: '关闭窗口', accelerator: 'Alt+F4', scope: 'app' },
  {
    id: 'app:quit',
    label: '退出 Aster',
    accelerator: 'CmdOrCtrl+Q',
    scope: 'app',
    keywords: ['quit', 'exit', '退出']
  },

  // --- tabs ---------------------------------------------------------------------------------
  { id: 'tabs:create', label: '新标签页', accelerator: 'CmdOrCtrl+T', scope: 'app', keywords: ['new', 'tab'] },
  {
    id: 'tabs:newPrivate',
    label: '新建隐私窗口',
    accelerator: 'CmdOrCtrl+Shift+N',
    scope: 'app',
    keywords: ['private', 'incognito', '隐私', '无痕']
  },
  { id: 'tabs:close', label: '关闭标签页', accelerator: 'CmdOrCtrl+W', scope: 'tab', keywords: ['close', 'tab'] },
  {
    id: 'tabs:closeOthers',
    label: '关闭其他标签',
    accelerator: null,
    scope: 'tab',
    keywords: ['close', 'others', 'clear', '关闭', '其他']
  },
  { id: 'tabs:toggleMute', label: '静音这个标签', accelerator: null, scope: 'tab', keywords: ['mute', 'silence', '声音'] },
  { id: 'tabs:reopen', label: '重新打开关闭的标签页', accelerator: 'CmdOrCtrl+Shift+T', scope: 'app', keywords: ['reopen', 'undo'] },
  { id: 'tabs:next', label: '下一个标签页', accelerator: 'Ctrl+Tab', scope: 'app', keywords: ['next', 'tab'] },
  { id: 'tabs:previous', label: '上一个标签页', accelerator: 'Ctrl+Shift+Tab', scope: 'app', keywords: ['previous', 'tab'] },
  { id: 'tabs:activate', label: '切换到该标签页', accelerator: null, scope: 'tab' },
  { id: 'tabs:navigate', label: '聚焦地址栏', accelerator: 'CmdOrCtrl+L', scope: 'app', keywords: ['address', 'location', 'url'] },
  { id: 'tabs:back', label: '后退', accelerator: 'Alt+Left', scope: 'tab', keywords: ['back'] },
  { id: 'tabs:forward', label: '前进', accelerator: 'Alt+Right', scope: 'tab', keywords: ['forward'] },
  { id: 'tabs:reload', label: '刷新', accelerator: 'CmdOrCtrl+R', scope: 'tab', keywords: ['reload', 'refresh'] },
  { id: 'tabs:stop', label: '停止加载', accelerator: 'Esc', scope: 'tab', keywords: ['stop'] },
  { id: 'tabs:pin', label: '固定标签页', accelerator: null, scope: 'tab', keywords: ['pin', '固定', 'pinned'] },
  { id: 'tabs:unpin', label: '取消固定', accelerator: null, scope: 'tab', keywords: ['unpin', '取消固定'] },
  { id: 'tabs:moveToGroup', label: '移动到分组', accelerator: null, scope: 'tab', keywords: ['group', 'move', '分组', '移动'] },
  { id: 'tabs:groupNew', label: '新建标签分组', accelerator: null, scope: 'app', keywords: ['group', 'new', '分组', '新建'] },
  { id: 'groups:rename', label: '重命名分组', accelerator: null, scope: 'group', keywords: ['rename', 'group', '重命名'] },
  { id: 'groups:recolor', label: '更改分组颜色', accelerator: null, scope: 'group', keywords: ['color', 'colour', 'group', '颜色'] },
  { id: 'groups:dissolve', label: '解散分组', accelerator: null, scope: 'group', keywords: ['dissolve', 'group', '解散'] },

  // --- places -------------------------------------------------------------------------------
  { id: 'history:open', label: '历史记录', accelerator: 'CmdOrCtrl+H', scope: 'app', keywords: ['history'] },
  { id: 'find:open', label: '在页面中查找', accelerator: 'CmdOrCtrl+F', scope: 'page', keywords: ['find', 'search'] },
  {
    id: 'zoom:in',
    label: '放大页面',
    accelerator: 'CmdOrCtrl+=',
    scope: 'page',
    keywords: ['zoom', 'bigger', '放大']
  },
  {
    id: 'zoom:out',
    label: '缩小页面',
    accelerator: 'CmdOrCtrl+-',
    scope: 'page',
    keywords: ['zoom', 'smaller', '缩小']
  },
  {
    id: 'zoom:reset',
    label: '恢复页面缩放',
    accelerator: 'CmdOrCtrl+0',
    scope: 'page',
    keywords: ['zoom', 'reset', '缩放']
  },
  { id: 'page:print', label: '打印页面', accelerator: 'CmdOrCtrl+P', scope: 'page', keywords: ['print'] },
  { id: 'page:viewSource', label: '查看页面源码', accelerator: 'CmdOrCtrl+U', scope: 'page', keywords: ['source'] },
  { id: 'page:translatePage', label: '翻译整页', accelerator: null, scope: 'page', keywords: ['translate', 'page', '整页'] },
  { id: 'page:translateSelection', label: '翻译选中文字', accelerator: null, scope: 'page', keywords: ['translate'] },
  { id: 'page:translateOriginal', label: '显示原文', accelerator: null, scope: 'page', keywords: ['translate', 'original', '原文'] },
  { id: 'page:translateSuppress', label: '本页不译', accelerator: null, scope: 'page', keywords: ['translate', 'never', '不译'] },
  { id: 'page:translateSiteAlways', label: '此站始终翻译', accelerator: null, scope: 'page', keywords: ['translate', 'always', '始终'] },
  { id: 'page:translateSiteNever', label: '此站不再翻译', accelerator: null, scope: 'page', keywords: ['translate', 'never', '不再'] },
  { id: 'page:reader', label: '阅读模式', accelerator: null, scope: 'page', keywords: ['reader', 'article', 'readability', '正文'] },
  { id: 'page:devTools', label: '开发者工具', accelerator: 'F12', scope: 'page', keywords: ['devtools', 'inspector'] },
  { id: 'bookmarks:add', label: '收藏此页', accelerator: 'CmdOrCtrl+D', scope: 'page', keywords: ['bookmark', 'favorite'] },
  { id: 'activity:open', label: '活动记录', accelerator: 'CmdOrCtrl+Shift+A', scope: 'app', keywords: ['activity', 'log'] },
  { id: 'downloads:open', label: '下载', accelerator: 'CmdOrCtrl+J', scope: 'app', keywords: ['downloads'] },
  { id: 'bookmarks:open', label: '书签', accelerator: 'CmdOrCtrl+Shift+O', scope: 'app', keywords: ['bookmarks'] },
  { id: 'palette:open', label: '命令面板', accelerator: 'CmdOrCtrl+K', scope: 'app', keywords: ['palette', 'command'] },
  { id: 'settings:open', label: '设置', accelerator: 'CmdOrCtrl+,', scope: 'app', keywords: ['settings', 'preferences'] },
  {
    id: 'skills:record',
    label: '录制技能…',
    accelerator: null,
    scope: 'app',
    keywords: ['record', 'skill', '录制', '技能']
  },

  // --- agent --------------------------------------------------------------------------------
  { id: 'agent:toggle', label: '显示 / 隐藏 Agent 面板', accelerator: 'CmdOrCtrl+E', scope: 'app', keywords: ['agent', 'panel'] },
  { id: 'tabs:split', label: '分屏显示当前标签', accelerator: 'CmdOrCtrl+\\', scope: 'tab', keywords: ['split', 'pane'] },
  // The direction is the one `browser-manager` implements: takeOverTab() makes the page the user's
  // (agent=false), handBackTab() gives it back to the agent. The old labels said the opposite, so the
  // palette and the menus named the other action's effect.
  { id: 'tabs:takeOver', label: '由我接管此页', accelerator: 'CmdOrCtrl+.', scope: 'tab', keywords: ['takeover', 'agent', '接管', '我的'] },
  { id: 'tabs:handBack', label: '交还给 Agent', accelerator: 'CmdOrCtrl+Shift+.', scope: 'tab', keywords: ['handback', 'agent', '交还'] }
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
    [action.label, ...(action.keywords ?? [])].some((word) => word.toLowerCase().includes(needle))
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
  { id: 'page:translateSiteAlways', reason: 'the site rule is one channel with an argument; the always row passes "always" to page:translateSite' },
  { id: 'page:translateSiteNever', reason: 'same channel as the always row, with "never"; a second endpoint would be one handler carries both rules' },
  { id: 'page:devTools', reason: 'same single channel as the print command, one argument further along' },
  // Pinning and grouping are renderer gestures whose state lives in main; the row names the desired
  // state, and the one handler for pins plus the move channel are what actually change it.
  { id: 'tabs:pin', reason: 'the menu row and the palette ask for one desired state; the tab list redraws from the push that follows' },
  { id: 'tabs:unpin', reason: 'the same handler as pin with the opposite boolean; a second channel would be one handler carries both rules' },
  { id: 'tabs:moveToGroup', reason: 'the tab menu cannot draw submenus, so the row opens a renderer picker and the chosen picker row performs the move' },
  { id: 'tabs:groupNew', reason: 'creating a group starts as an inline form in the sidebar; nothing crosses the bridge until the form is submitted' },
  { id: 'groups:rename', reason: 'the group header opens an inline editor, and the editor writes the finished name through the groups channel' },
  { id: 'groups:recolor', reason: 'the header opens a swatch row; the chosen swatch is written through the groups channel with no channel per colour' },
  { id: 'groups:dissolve', reason: 'dissolving asks nothing after the menu row is chosen, so the dispatcher calls the groups channel directly' }
]

/** The IPC channel an action ends up on, or null when it stays in the renderer. */
export const channelFor = (id: ActionId): string | null =>
  RENDERER_ONLY.some((entry) => entry.id === id) ? null : `aster:${id}`
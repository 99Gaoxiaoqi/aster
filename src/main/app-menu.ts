/**
 * The application menu: a thin view of `ACTIONS`, not a second table of things the app can do.
 *
 * Every row that is not an Electron role carries an `ActionId` from `shared/actions.ts`, and clicking it sends the
 * same `aster:action` event the keyboard layer sends. That is why the menu has no accelerators: `shortcuts.ts`
 * already owns those keys and delivers them through `before-input-event`, and a menu accelerator would deliver the
 * same key a second time - pressing Ctrl+= would zoom twice while every unit test stayed green.
 *
 * Kept free of `electron` imports so the template can be built and inspected in a node test. `index.ts` owns the
 * one call that turns it into a real menu.
 */
import type { ActionId } from '../shared/actions'

/** The subset of Electron's menu item shape this module builds. */
export interface AppMenuItem {
  label?: string
  role?: string
  type?: 'separator'
  submenu?: AppMenuItem[]
  click?: () => void
}

export interface AppMenuDeps {
  /** Runs one action through the same path the keyboard uses. */
  run: (id: ActionId) => void
  /** Whether a skill recording is open, for the File row's label. Absent means not recording. */
  recording?: () => boolean
}

export const buildAppMenuTemplate = (deps: AppMenuDeps): AppMenuItem[] => [
  {
    label: '文件',
    submenu: [
      { label: '新窗口', click: () => deps.run('window:new') },
      { label: '新标签页', click: () => deps.run('tabs:create') },
      { label: '新建隐私窗口', click: () => deps.run('tabs:newPrivate') },
      // The label follows the recorder's state, as a start/stop row reads; the window rebuilds the menu
      // when recording changes, because a menu built once would keep saying "record" while it records.
      { label: deps.recording?.() === true ? '停止录制' : '录制技能…', click: () => deps.run('skills:record') },
      { type: 'separator' },
      { label: '关闭标签页', click: () => deps.run('tabs:close') },
      { type: 'separator' },
      { label: '设置', click: () => deps.run('settings:open') },
      { type: 'separator' },
      { label: '退出', role: 'quit' }
    ]
  },
  {
    label: '编辑',
    submenu: [
      { label: '撤销', role: 'undo' },
      { label: '重做', role: 'redo' },
      { type: 'separator' },
      { label: '剪切', role: 'cut' },
      { label: '复制', role: 'copy' },
      { label: '粘贴', role: 'paste' },
      { label: '全选', role: 'selectAll' }
    ]
  },
  {
    label: '视图',
    submenu: [
      { label: '刷新', click: () => deps.run('tabs:reload') },
      { label: '后退', click: () => deps.run('tabs:back') },
      { label: '前进', click: () => deps.run('tabs:forward') },
      { type: 'separator' },
      { label: '放大页面', click: () => deps.run('zoom:in') },
      { label: '缩小页面', click: () => deps.run('zoom:out') },
      { label: '恢复页面缩放', click: () => deps.run('zoom:reset') },
      { type: 'separator' },
      { label: '阅读模式', click: () => deps.run('page:reader') },
      { label: '开发者工具', click: () => deps.run('page:devTools') },
      { type: 'separator' },
      { label: '全屏 / 退出全屏', click: () => deps.run('window:fullscreen') }
    ]
  },
  {
    label: '历史',
    submenu: [
      { label: '历史记录', click: () => deps.run('history:open') },
      { label: '书签', click: () => deps.run('bookmarks:open') },
      { label: '活动记录', click: () => deps.run('activity:open') },
      { label: '下载', click: () => deps.run('downloads:open') }
    ]
  },
  {
    label: '帮助',
    submenu: [{ label: '关于 Aster', role: 'about' }]
  }
]

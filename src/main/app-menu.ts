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
import { actionById, translated, type ActionId, type Bilingual } from '../shared/actions'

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
  /** The language the window is drawn in. A native menu cannot ask the renderer, so it is passed in. */
  language: 'zh-CN' | 'en'
}

const MENU_TITLES = {
  file: { zh: '文件', en: 'File' },
  edit: { zh: '编辑', en: 'Edit' },
  view: { zh: '视图', en: 'View' },
  history: { zh: '历史', en: 'History' },
  help: { zh: '帮助', en: 'Help' }
} as const satisfies Record<string, Bilingual>

export const buildAppMenuTemplate = (deps: AppMenuDeps): AppMenuItem[] => {
  const title = (name: keyof typeof MENU_TITLES): string => translated(MENU_TITLES[name], deps.language)
  // Every action row reads its words from the one table. This file used to spell them again, which is how a
  // menu row and the palette row for the same action could say different things.
  const row = (id: ActionId, label?: Bilingual): AppMenuItem => {
    const action = actionById(id)
    const text = label ?? action?.label
    return {
      label: text === undefined ? id : translated(text, deps.language),
      click: () => deps.run(id)
    }
  }

  return [
  {
    label: title('file'),
    submenu: [
      row('window:new'),
      row('tabs:create'),
      row('tabs:newPrivate'),
      // The label follows the recorder's state, as a start/stop row reads; the window rebuilds the menu
      // when recording changes, because a menu built once would keep saying "record" while it records.
      row('skills:record', deps.recording?.() === true
        ? { zh: '停止录制', en: 'Stop recording' }
        : undefined),
      // The same command the palette and the sidebar button run: one page, one instance.
      row('skills:open'),
      { type: 'separator' },
      row('tabs:close'),
      { type: 'separator' },
      row('settings:open'),
      { type: 'separator' },
      { label: '退出', role: 'quit' }
    ]
  },
  {
    label: title('edit'),
    submenu: [
      { label: translated({ zh: '撤销', en: 'Undo' }, deps.language), role: 'undo' },
      { label: translated({ zh: '重做', en: 'Redo' }, deps.language), role: 'redo' },
      { type: 'separator' },
      { label: translated({ zh: '剪切', en: 'Cut' }, deps.language), role: 'cut' },
      { label: translated({ zh: '复制', en: 'Copy' }, deps.language), role: 'copy' },
      { label: translated({ zh: '粘贴', en: 'Paste' }, deps.language), role: 'paste' },
      { label: translated({ zh: '全选', en: 'Select all' }, deps.language), role: 'selectAll' }
    ]
  },
  {
    label: title('view'),
    submenu: [
      row('tabs:reload'),
      row('tabs:back'),
      row('tabs:forward'),
      { type: 'separator' },
      row('zoom:in'),
      row('zoom:out'),
      row('zoom:reset'),
      { type: 'separator' },
      row('page:reader'),
      row('page:devTools'),
      { type: 'separator' },
      row('window:fullscreen')
    ]
  },
  {
    label: title('history'),
    submenu: [
      row('history:open'),
      row('bookmarks:open'),
      row('activity:open'),
      row('downloads:open')
    ]
  },
  {
    label: title('help'),
    submenu: [{ label: '关于 Aster', role: 'about' }]
  }
  ]
}

/**
 * The right-click menu for a page.
 *
 * Three menus originate here - page, link and selection - because they belong to a
 * `WebContentsView`, and only the main process sees that view's events. The fourth (the tab strip)
 * is app chrome drawn by the renderer; it reads the same model from `shared/context-menu.ts`.
 *
 * Deliberate choices:
 *
 * 1. **No `import { Menu } from 'electron'`.** The runtime is injected. Electron is not loadable
 *    from a node test, so a module that imports it can only be checked by launching the app - and
 *    the most valuable thing to check here is "which rows, in which order, enabled or not", which
 *    needs no window at all.
 * 2. **`run(id)` is bound per attachment.** The caller closes over the tab id, so this file never
 *    learns about tab ids, ownership or navigation state beyond what the context carries. That is
 *    also why a page menu can act on the tab it was opened on without an extra IPC payload.
 * 3. **An empty menu is not shown.** Electron happily pops a zero-row box; a right-click that does
 *    nothing visible reads as a broken app, so we skip the popup instead.
 */

import { type ActionId, type Bilingual, translated } from '../shared/actions'
import {
  EMPTY_MENU_CONTEXT,
  type MenuContext,
  type MenuItem,
  type MenuKind,
  type MenuRole,
  menuItemsFor
} from '../shared/context-menu'

/** The subset of `Electron.MenuItemConstructorOptions` this file builds. */
export interface TemplateItem {
  readonly label?: string
  readonly enabled?: boolean
  readonly type?: 'normal' | 'separator'
  readonly role?: string
  readonly accelerator?: string
  readonly click?: () => void
}

/** The subset of `Electron.Menu` this file uses, so a test can stand in for it. */
export interface MenuRuntime {
  buildFromTemplate(template: readonly TemplateItem[]): {
    popup(options?: { window?: unknown }): void
  }
}

/** The fields of Electron's context-menu params that decide which menu opens. */
export interface ContextMenuParams {
  readonly linkURL?: string
  readonly selectionText?: string
  readonly isEditable?: boolean
}

/** The subset of `WebContents` this file subscribes to. */
export interface ContextMenuHost {
  on(event: 'context-menu', listener: (event: unknown, params: ContextMenuParams) => void): unknown
  removeListener?(event: 'context-menu', listener: (event: unknown, params: ContextMenuParams) => void): unknown
  isDestroyed?(): boolean
}

export interface ContextMenuDeps {
  readonly runtime: MenuRuntime
  /** Passed through to `popup`, so the menu is modal to the right window. */
  readonly window?: unknown
  /** Runs an action on the tab this attachment belongs to, with the menu's own context. */
  readonly run: (id: ActionId, context: MenuContext) => void
  /** Opens the link a link menu was opened on in the Quick Look card, when a row asks for it. */
  readonly openLink?: (url: string) => void
  /** Clipboard writer, injected so this file does not import `electron.clipboard`. */
  readonly writeText: (text: string) => void
  /** Which language to build the rows in. Read per popup, so a language change needs no re-attach. */
  readonly language: () => 'zh-CN' | 'en'
  /**
   * Extra context the caller knows (canGoBack, ownership, ...). Merged over the defaults on every
   * popup: a function when the caller's state moves (a tab navigates, an agent takes it over), a
   * plain object when it cannot. A value captured once at attach time would freeze the menu on the
   * tab as it was the moment the tab was created.
   */
  readonly context?: Partial<MenuContext> | (() => Partial<MenuContext>)
}

/**
 * Link beats selection beats page. A right-click on a link that also has text selected should still
 * offer "copy link address" - that is the more specific intent, and the selection is still reachable
 * through the copy row that every menu carries.
 */
export const menuKindFor = (params: ContextMenuParams): MenuKind => {
  if ((params.linkURL ?? '') !== '') return 'link'
  if ((params.selectionText ?? '').trim() !== '') return 'selection'
  return 'page'
}

/** The context a menu is built against: what the event says, overridden by what the caller knows. */
export const contextFor = (params: ContextMenuParams, extra: Partial<MenuContext> = {}): MenuContext => ({
  ...EMPTY_MENU_CONTEXT,
  ...extra,
  linkUrl: params.linkURL ?? '',
  selectionText: params.selectionText ?? ''
})

const ROLE_NAMES: Record<MenuRole, string> = {
  undo: 'undo',
  redo: 'redo',
  cut: 'cut',
  copy: 'copy',
  paste: 'paste',
  selectAll: 'selectAll'
}

/**
 * Model rows to Electron rows.
 *
 * A separator is emitted before a row that asked for one, rather than after the previous row: the
 * first row of a menu never gets one, and a group that lost all its rows does not leave a stray
 * line behind.
 */
export const templateFor = (
  items: readonly MenuItem[],
  deps: {
    run: (id: ActionId) => void
    writeText: (text: string) => void
    openLink?: () => void
    /** The language the window is drawn in: a native menu is built from this table, so it is read here. */
    language: 'zh-CN' | 'en'
  }
): TemplateItem[] => {
  const text = (label: Bilingual): string => translated(label, deps.language)
  const template: TemplateItem[] = []

  for (const item of items) {
    if (item.separated && template.length > 0) template.push({ type: 'separator' })
    if (item.kind === 'action') {
      template.push({
        label: text(item.label),
        enabled: item.enabled,
        ...(item.accelerator === null ? {} : { accelerator: item.accelerator }),
        click: () => deps.run(item.id)
      })
      continue
    }
    if (item.kind === 'quickLook') {
      template.push({ label: text(item.label), enabled: deps.openLink !== undefined, click: () => deps.openLink?.() })
      continue
    }
    if (item.kind === 'role') {
      template.push({ label: text(item.label), role: ROLE_NAMES[item.role], enabled: item.enabled })
      continue
    }
    template.push({ label: text(item.label), click: () => deps.writeText(item.text) })
  }

  return template
}

/**
 * Wire one WebContents. Returns the detach function because a tab can be closed while the app keeps
 * running, and a listener left on a destroyed host is a leak that surfaces as a crash later.
 */
export const attachContextMenu = (host: ContextMenuHost, deps: ContextMenuDeps): (() => void) => {
  const listener = (_event: unknown, params: ContextMenuParams): void => {
    if (host.isDestroyed?.() === true) return
    const kind = menuKindFor(params)
    const extra = typeof deps.context === 'function' ? deps.context() : deps.context
    const context = contextFor(params, extra)
    const items = menuItemsFor(kind, context)
    if (items.length === 0) return
    deps.runtime.buildFromTemplate(
      templateFor(items, {
        run: (id) => deps.run(id, context),
        writeText: deps.writeText,
        language: deps.language(),
        ...(deps.openLink === undefined ? {} : { openLink: () => deps.openLink?.(context.linkUrl) })
      })
    ).popup(deps.window === undefined ? {} : { window: deps.window })
  }

  host.on('context-menu', listener)

  return () => {
    host.removeListener?.('context-menu', listener)
  }
}

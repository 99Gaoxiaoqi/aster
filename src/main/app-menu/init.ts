/**
 * The application menu: when it is rebuilt, and what it takes from the moment it was built.
 *
 * `app-menu.ts` says which rows exist. This file says two things it cannot: that the menu is one object
 * for the whole process, and that some of its values are only true until the next change.
 *
 * The whole rule, in one sentence and in this file only: **`language` and `recording` are read once per
 * `install()` and baked into the rows, while `targetWindow` is read once per click and never baked.**
 *
 * Why that split and not the other way round:
 * - A native menu cannot ask the renderer anything, so the language has to arrive as a value at build
 *   time; a menu built once keeps the old language until it is rebuilt.
 * - `app-menu.ts` builds the recording row's label from `recording()` while the template is built, so a
 *   menu built while idle keeps offering "record" after a recording starts.
 * - The target window must NOT be baked: baking it sends every row to whichever window was focused at
 *   build time, which is the bug where File > New Tab acts on a window nobody is looking at.
 *
 * Getting either direction backwards is silent - the menu still opens and the rows still work, they just
 * act on the wrong thing or say the wrong thing. That is why the sentence above is here, in one place,
 * rather than half in `app-menu.ts` and half at a mutable pointer in the composition root.
 */

import { Menu, type BrowserWindow } from 'electron'
import { buildAppMenuTemplate } from '../app-menu'
import { ACTION_EVENT } from '../shortcuts'
import type { PageLanguage } from '../../shared/page-copy'

export interface AppMenuDeps {
  /** The window a row acts on. Read per click, never cached. */
  targetWindow: () => BrowserWindow | null
  /** Whether a skill recording is open. Read once per `install()`. */
  recording: () => boolean
  /** The language to label the rows in. Read once per `install()`. */
  language: () => PageLanguage
}

export interface AppMenu {
  /** Install a menu built from the values as they are right now. Call again when either changes. */
  install: () => void
}

export function initAppMenu(deps: AppMenuDeps): AppMenu {
  const install = (): void => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildAppMenuTemplate({
          run: (id) => {
            // Per click, so the row follows the window in use. See the sentence at the top of this file.
            const win = deps.targetWindow()
            if (win !== null && !win.isDestroyed()) win.webContents.send(ACTION_EVENT, id)
          },
          recording: () => deps.recording(),
          language: deps.language()
        }) as unknown as Electron.MenuItemConstructorOptions[]
      )
    )
  }

  return { install }
}

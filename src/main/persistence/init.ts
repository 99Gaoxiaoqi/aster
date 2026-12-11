/**
 * What this app remembers about itself on disk: where windows sat, which tabs were open, which engine
 * this is.
 *
 * These were three functions in the middle of the composition root, which is why a change to "how a
 * window's shape is stored" meant opening a 5,269-line file. The code is the same; only the facts it
 * needs arrive as parameters now, so nothing here imports `index.ts`.
 *
 * Ordering matters in both directions, and it is the reason this is a handle rather than five loose
 * functions:
 *
 * - `readWindowStates` / `readSession` must run **before** any window is created - a window created
 *   first would get a default shape, and the remembered one would arrive too late to apply.
 * - `writeWindowStateList` / `writeSession` must run **after** the registries are updated, because they
 *   write what the live maps hold (`windows.regular()` and the per-window shape). They are called from
 *   the window's own "shape changed" timer and from the shutdown path, never at start-up.
 *
 * Each file is written to a temporary name and renamed, and a failed write never throws: a window that
 * cannot remember where it was must still close.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  parseSessionWindows,
  serializeSessionWindows,
  type SessionWindows
} from '../../shared/tab-session'
import {
  DEFAULT_WINDOW_STATE,
  parseWindowStates,
  serializeWindowStates,
  type WindowState
} from '../window-state'

export interface PersistenceDeps {
  /** The directory every one of these files lives in. Owned by the composition root. */
  userDataDir: () => string
  /** The regular windows, in the registry's order, as the window-state write needs them. */
  regularWindows: () => readonly { id: number }[]
  /** One window's last known shape, or undefined if it was never recorded. */
  windowStateOf: (id: number) => WindowState | undefined
}

export interface Persistence {
  readWindowStates: () => WindowState[]
  writeWindowStateList: () => void
  readSession: () => SessionWindows
  writeSession: (state: SessionWindows) => void
  writeRuntimeRecord: () => void
}

export function initPersistence(deps: PersistenceDeps): Persistence {
  const { userDataDir, regularWindows, windowStateOf } = deps

  /**
   * Where the window's shape lives, and the two operations the window needs.
   *
   * A separate file from `session.json` on purpose: the session is tabs and groups, and a window's size is
   * not a reason to rewrite the tab list; a corrupt session file must not lose the window's place either.
   */
  function windowStatePath(): string {
    return join(userDataDir(), 'window.json')
  }

  function readWindowStates(): WindowState[] {
    try {
      const file = windowStatePath()
      if (!existsSync(file)) return [{ ...DEFAULT_WINDOW_STATE }]
      return parseWindowStates(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      return [{ ...DEFAULT_WINDOW_STATE }]
    }
  }

  /** Write every regular window's remembered shape, in the registry's order. */
  function writeWindowStateList(): void {
    const states = regularWindows().map(
      (entry) => windowStateOf(entry.id) ?? { ...DEFAULT_WINDOW_STATE }
    )
    try {
      const file = windowStatePath()
      mkdirSync(dirname(file), { recursive: true })
      const temporary = `${file}.${process.pid}.tmp`
      // 0600: where a person's window sat is not a secret, but the settings directory is private as a
      // rule, and a second policy for one file is how a private directory grows a readable corner.
      writeFileSync(temporary, JSON.stringify(serializeWindowStates(states)), { mode: 0o600 })
      renameSync(temporary, file)
    } catch {
      // A failed window-state write must not stop the app from closing.
    }
  }

  function readSession(): SessionWindows {
    try {
      const file = sessionPath()
      if (!existsSync(file)) return parseSessionWindows(null)
      // The parser owns every version this build has written: bare url strings, then tabs with ownership,
      // then pinned flags and user groups, and now a list of windows. A cast here would make an old file a
      // runtime shape error.
      return parseSessionWindows(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      return parseSessionWindows(null)
    }
  }

  /** Write every regular window's snapshot. Private and Little windows never have one in the map. */
  function writeSession(state: SessionWindows): void {
    try {
      const file = sessionPath()
      mkdirSync(dirname(file), { recursive: true })
      const temporary = `${file}.${process.pid}.tmp`
      const contents = JSON.stringify(serializeSessionWindows(state))
      writeFileSync(temporary, contents, { mode: 0o600 })
      renameSync(temporary, file)
    } catch {
      // A failed session write should not prevent shutdown.
    }
  }

  /**
   * What engine this is, written once at startup.
   *
   * Added because "which runtime is this build running" was asked twice and answered both times by comparing
   * binary sizes - which is a guess dressed as a measurement. A build that generates Chrome's identity in C++
   * reports a vendor string here; the stock one does not.
   */
  function writeRuntimeRecord(): void {
    try {
      const file = join(userDataDir(), 'runtime.json')
      const record = {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        vendor: process.versions.kaze === undefined ? null : 'kaze:' + process.versions.kaze,
        at: new Date().toISOString()
      }
      writeFileSync(file, JSON.stringify(record, null, 2))
    } catch {
      // A diagnostic that fails must not stop the app from opening.
    }
  }

  function sessionPath(): string {
    return join(userDataDir(), 'session.json')
  }

  return { readWindowStates, writeWindowStateList, readSession, writeSession, writeRuntimeRecord }
}

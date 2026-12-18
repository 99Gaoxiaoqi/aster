/**
 * Main-process failures that no caller caught, recorded instead of shown as a modal.
 *
 * Electron's default for an uncaught main-process error is a dialog that blocks the whole browser. A
 * background failure (a timer, a teardown, a promise nobody awaited) should not take the window away
 * from the person using it: it is written to `main.log` and the process keeps going. The log lives
 * beside the app's other user data, rotates at one megabyte, and is readable from Settings.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'node:util'

/** The log keeps the last this many bytes (one older file beside it). */
export const LOG_MAX = 1_000_000
const LOG_NAME = 'main.log'

export interface LogSnapshot {
  path: string
  lines: string[]
}

let currentDir: (() => string) | null = null
let installed = false
let mirrorInstalled = false

const originalConsole = {
  warn: console.warn.bind(console),
  error: console.error.bind(console)
}

export const logFilePath = (dir: string): string => join(dir, LOG_NAME)

/** Append one line to `main.log`, rotating the previous file when it has grown past LOG_MAX. */
export const appendMainLog = (dir: string, kind: string, text: string): void => {
  try {
    mkdirSync(dir, { recursive: true })
    const file = logFilePath(dir)
    try {
      if (statSync(file).size > LOG_MAX) renameSync(file, `${file}.1`)
    } catch {
      // No log yet, or the old file could not be rotated: appending is still better than losing the line.
    }
    appendFileSync(file, `${new Date().toISOString()} ${kind} ${text}\n`)
  } catch {
    // A log that cannot be written must not become the next uncaught error.
  }
}

/** Write a line now, even before the process-wide handlers are installed. */
export const writeMainLog = (kind: string, text: string, dir?: string): void => {
  const target = dir ?? currentDir?.()
  if (target === undefined || target === null || target === '') return
  appendMainLog(target, kind, text)
}

const textOf = (error: unknown): string =>
  error instanceof Error ? (error.stack ?? error.message) : String(error)

/** Record one uncaught failure under the given kind. Exported so a caller can test the log without
 * throwing through the whole process. */
export const recordUnexpected = (
  kind: 'uncaughtException' | 'unhandledRejection',
  error: unknown,
  dir?: string
): void => {
  writeMainLog(kind, textOf(error), dir)
}

/** Read the last `maxLines` lines of main.log (empty when it does not exist yet). */
export const readRecentLog = (dir: string, maxLines = 80): LogSnapshot => {
  const path = logFilePath(dir)
  try {
    const lines = readFileSync(path, 'utf8').split(/\r?\n/)
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
    return { path, lines: lines.slice(-Math.max(0, maxLines)) }
  } catch {
    return { path, lines: [] }
  }
}

/**
 * Install the process-wide handlers once. Calling again updates the log directory (tests and a
 * re-bootstrap use this) without stacking duplicate listeners.
 */
export const installUnexpectedErrors = (logDir: () => string): void => {
  currentDir = logDir
  if (installed) return
  installed = true

  // No console on a Windows app started from the Start menu: writing to its stream fails with EPIPE,
  // which is itself an uncaught error. The file is the record; the console is only a convenience.
  for (const stream of [process.stdout, process.stderr]) stream?.on?.('error', () => {})

  if (!mirrorInstalled) {
    mirrorInstalled = true
    for (const level of ['warn', 'error'] as const) {
      const original = originalConsole[level]
      console[level] = (...args: unknown[]) => {
        try {
          original(...args)
        } catch {
          // No console.
        }
        writeMainLog(level, format(...args))
      }
    }
  }

  process.on('uncaughtException', (error) => {
    writeMainLog('uncaughtException', textOf(error))
  })
  process.on('unhandledRejection', (reason) => {
    writeMainLog('unhandledRejection', textOf(reason))
  })
}

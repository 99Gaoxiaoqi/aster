/**
 * What a launch's command line asks the browser to open.
 *
 * Windows and Linux hand an app a link or a file as an argument (default browser, "Open with"),
 * including on the second-instance event. Electron's argv also carries its own switches and, in
 * development, the app path - both of which would otherwise become a page named `--inspect` or `.`.
 *
 * Pure on purpose: `isFile` and the platform's path rules are injected, so every branch is tested
 * without a filesystem or an Electron process.
 */

import { statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** The four path operations this parser uses, so Windows' rules can be injected in a test. */
export interface PathRules {
  readonly sep: string
  isAbsolute(value: string): boolean
  normalize(value: string): string
  resolve(...parts: string[]): string
}

/** Addresses another app hands the browser to open. */
const OPENABLE = /^(https?|file):/i

/**
 * This launch's own arguments: past the executable and, in development, past the app path.
 *
 * A fixed offset cannot do this. On `second-instance` Electron inserts its own switches *before* the
 * app path, so the argv a running app receives looks like
 * `[electron.exe, --secure-schemes=…, --inspect=…, ., https://example.com]` - slicing two entries off
 * leaves `.` in the list, which then resolves to the install folder and is opened as a page. The
 * position of a switch is not something this parser can assume, so it drops arguments by kind: the
 * executable, every switch, and - only in development - the first remaining argument, which is the
 * app path. Nothing here looks at the text of the app path itself.
 */
export const appArguments = (argv: readonly string[], defaultApp: boolean): string[] => {
  const kept: string[] = []
  let literal = false
  for (const argument of argv.slice(1)) {
    if (argument === '') continue
    if (!literal && argument === '--') {
      // The marker itself is not a target; after it, a leading dash is part of a file name.
      literal = true
      continue
    }
    if (!literal && argument.startsWith('-')) continue
    kept.push(argument)
  }
  return defaultApp ? kept.slice(1) : kept
}

/**
 * The addresses and existing files in `argv`, in order.
 *
 * Switches are skipped; after a bare `--` every argument is literal, which is how an installer passes
 * a file whose name starts with a dash. A relative path resolves from the launching shell's
 * directory, not from wherever the app happens to sit.
 */
export const launchTargets = (
  argv: readonly string[],
  cwd: string,
  isFile: (file: string) => boolean,
  paths: PathRules = path
): string[] => {
  const targets: string[] = []
  let literal = false
  for (const argument of argv) {
    if (argument === '') continue
    if (!literal && argument === '--') {
      literal = true
      continue
    }
    if (!literal && argument.startsWith('-') && !OPENABLE.test(argument)) continue
    if (OPENABLE.test(argument)) {
      targets.push(argument)
      continue
    }
    // A drive letter's colon is not a scheme (`C:\...`); only a real path reaches this line.
    const file = paths.isAbsolute(argument) ? paths.normalize(argument) : paths.resolve(cwd, argument)
    if (isFile(file)) targets.push(pathToFileURL(file, { windows: paths.sep === '\\' }).toString())
  }
  return targets
}

/**
 * What a path argument actually is: a file, a directory, or nothing there.
 *
 * The parser's `isFile` answer has to be about the filesystem and not about existence, because a
 * directory exists too. A directory argument is not a page and not something this parser may turn into
 * a `file://` target - opening one lands on Chromium's "file not found" page, which is how a stray `.`
 * in a second-instance argv became two Little Windows.
 */
export type PathKind = 'file' | 'directory' | 'missing'

export const classifyPath = (file: string): PathKind => {
  try {
    const stats = statSync(file)
    if (stats.isFile()) return 'file'
    return stats.isDirectory() ? 'directory' : 'missing'
  } catch {
    return 'missing'
  }
}

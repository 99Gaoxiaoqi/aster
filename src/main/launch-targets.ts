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
 * This launch's own arguments: past the executable and, when Electron runs an app folder in
 * development (`defaultApp`), past the app path.
 */
export const appArguments = (argv: readonly string[], defaultApp: boolean): string[] =>
  argv.slice(defaultApp ? 2 : 1)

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

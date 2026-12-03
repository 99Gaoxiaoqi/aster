// Where the app's own files live, and why a Chromium switch is not enough.
//
// `--user-data-dir` moves Chromium's profile (cache, cookies, Preferences). It does **not** move
// `app.getPath('userData')`, which is where every store in this app writes: bookmarks, spaces, history,
// activity, adblock, session, runtime, site permissions. Measured on 2026-11-22: a "temporary profile"
// run wrote `Preferences`, `session.json`, `activity.db-wal`, `history.jsonl` and `runtime.json` into
// `%APPDATA%\aster` at 21:00:33-43, i.e. into the owner's real data.
//
// So isolation needs a second switch of our own, applied **before** any store is constructed. This module
// is only the decision (which path, or none); the call to `app.setPath` belongs in the entry point, next to
// the other startup configuration.
//
// The decision is a pure function on purpose: "the app reads `%APPDATA%` during tests" is a claim about
// files, and a test cannot open a window - but it can check that the rule returns the isolated path and
// that an empty or blank variable does not silently become the current directory.
import { join } from 'node:path'

/** The environment variable a harness sets to keep a run away from the real profile. */
export const USER_DATA_ENV = 'ASTER_USER_DATA';

/**
 * The folder name the packaged app uses (`electron-builder.yml` says `productName: Aster`).
 *
 * It cannot be left to Electron's default: that default is the **launch shape**, not the product. Running
 * `electron .` reads `package.json` and uses `aster`; running `electron out/main/index.js` has no package to
 * read, so the same build writes `%APPDATA%\Electron`. The owner then inspects `%APPDATA%\Aster`, finds old
 * data, and sees a star that is already saved (`pressed=true`) while the file it names never changes. One
 * product, one profile, whichever way it is started.
 */
export const APP_PROFILE_NAME = 'Aster';

/** Where the app's own files go when no isolation override was asked for. */
export const defaultProfilePath = (appData: string): string => join(appData, APP_PROFILE_NAME);

export interface UserDataDecision {
  /** The directory to use, or `null` when no isolation override applies. */
  readonly path: string | null;
  /** Why, in a form a log line can print once. */
  readonly reason: 'packaged' | 'override' | 'unset' | 'blank';
}

/**
 * Which directory the app's own files should go in.
 *
 * Three rules, each from something that actually went wrong:
 *
 *   **A shipped app ignores the variable.** If an environment variable could move a packaged app's data
 *   folder, then whoever starts it chooses where its history, cookies and keys live. So the override is a
 *   development affordance, and the packaging check comes first.
 *
 *   **A blank value is "unset", not a path.** `''` would resolve to the process working directory: the run
 *   would look isolated and scatter stores into whatever folder the harness started in, which is harder to
 *   notice than not isolating at all.
 *
 *   **The value is trimmed, and the trimmed value is what gets used.** Checking `trim() !== ''` and then
 *   passing the raw string creates a directory whose name carries the whitespace; it exists, it is just not
 *   the one anybody typed.
 */
export const userDataDecision = (input: {
  readonly env: NodeJS.ProcessEnv;
  readonly isPackaged: boolean;
}): UserDataDecision => {
  // \unset\ is answered first, and the order is the whole point: "nobody asked for isolation" must be silent,
  // and a shipped app asked nothing on an ordinary launch. Checking packaging first made every packaged start
  // return \packaged\, which - under the logging rule this module exists to serve - printed a line on every
  // release launch and never in development. Measured, not reasoned: the ordering was reported with the module
  // compiled on its own, and the first two rows of that table were identical.
  const raw = input.env[USER_DATA_ENV];
  if (raw === undefined) return { path: null, reason: 'unset' };
  // Asked for, but refused: worth saying out loud, because the person who set the variable believes it worked.
  if (input.isPackaged) return { path: null, reason: 'packaged' };
  const trimmed = raw.trim();
  if (trimmed === '') return { path: null, reason: 'blank' };
  return { path: trimmed, reason: 'override' };
};
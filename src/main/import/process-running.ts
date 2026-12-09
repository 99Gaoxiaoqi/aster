/**
 * "Is that browser running?" without blocking the import.
 *
 * Windows has no `SingletonLock` symlink (Chromium holds a mutex), so the answer comes from `tasklist`.
 * It is advisory only: every database is read from a snapshot, so a running browser is supported - the
 * flag tells the UI whether a crashed tab's data may be a moment stale, nothing more. A missing or
 * failing `tasklist` answers "not running" rather than blocking an import that would have worked.
 *
 * This module runs inside `import-worker`, not the main process. `execFileSync` is therefore allowed
 * here: it blocks only the worker thread that exists to do this scan, never the main IPC loop.
 */
import { execFileSync } from 'node:child_process'

export const processRunning = (image: string | undefined): boolean => {
  if (image === undefined || image === '') return false
  try {
    const output = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/NH'], {
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true
    })
    return output.toLowerCase().includes(image.toLowerCase())
  } catch {
    return false
  }
}

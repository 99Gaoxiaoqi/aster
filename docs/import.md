# Importing from another browser

The Welcome wizard and Settings › Import are two doors onto one panel (`src/renderer/src/import-panel.tsx`).
The work is split the same way in main: detection, preview, cookie decryption and session replay run in a
Node worker (`src/main/import/import-worker.ts`); writing into this browser's profiles, sessions, bookmark
stores and extension manager runs on the main thread (`coordinator.ts`). Nothing decrypted is written to
disk or a log; it exists in memory only until it is handed to `Network.setCookie`.

## Supported browsers (Windows)

| Browser | User data root (from `%LOCALAPPDATA%`) | Cookies | Session | Extensions |
|---|---|---|---|---|
| Google Chrome | `Google\Chrome\User Data` | `Default\Network\Cookies` (or `Cookies`) | `Sessions\Session_*` | `Extensions\<id>\<version>` |
| Microsoft Edge | `Microsoft\Edge\User Data` | same layout | same | same |
| Brave | `BraveSoftware\Brave-Browser\User Data` | same | same | same |
| Vivaldi | `Vivaldi\User Data` | same | same | same |
| Arc | `Packages\TheBrowserCompany.Arc_*\LocalCache\Local\Arc\User Data` | same | sidebar (`StorableSidebar.json`) | same |
| Dia | `Dia\User Data` | same | same | same |

Profiles come from `Local State` → `profile.info_cache` in the browser's own order; a directory scan
(`Default`, `Profile N`) is the fallback when that file cannot be read. Arc is only listed when its Store
package folder exists, because its path cannot be guessed. Opera/Chromium are deliberately absent.

## Per-category notes

- **Cookies.** Chromium's `cookies` table is snapshotted (SQLite backup, else a file copy including
  `-wal`/`-shm`/`-journal`), values are decrypted (`v10`/`v11` AES-256-GCM, key from `Local State` unwrapped
  by DPAPI through a fixed PowerShell script with the blob on stdin), and rows become `Network.CookieParam`:
  domain vs host-only, path, SameSite, expiry, priority, source scheme/port and CHIPS `partitionKey`.
  Schema 24's SHA-256(host_key) prefix is verified and stripped. `v20` app-bound values are recognised,
  counted, and never attempted. Every cookie is written through DevTools' `Network.setCookie` in a hidden
  `WebContentsView` on the target profile's session; cookies already there are left alone.
- **Bookmarks.** `Bookmarks` JSON is parsed by the existing importer (http(s) only, de-duplicated by URL);
  landing is per target profile's `BookmarkStore`, counted from what the store accepted.
- **History.** The existing snapshot-read-delete path feeds a per-profile `history-imported.jsonl`; original
  visit times survive and re-import is de-duplicated by (url, visitedAt). Each profile reads its own file.
- **Tabs.** Chromium session files (`SNSS` command stream) are replayed: windows, tab order, pinned tabs,
  tab groups (name + colour index), selected tab, pruned/closed entries, truncated tails. Each source window
  opens in a window of its own; groups become Aster groups, pinned tabs stay pinned. For Arc, spaces and their
  pinned/Today tabs come from `StorableSidebar.json` and become Aster spaces.
- **Extensions.** `Preferences`/`Secure Preferences` list user store installs (component/default/OEM, themes
  and apps excluded). The installed `<id>/<version>` folder is copied to `Extensions/<id>/<version>_0`,
  and the extension's own storage (`Local Extension Settings`, `Sync Extension Settings`, its IndexedDB
  LevelDB/blob) is copied into the target session's storage path **before** it loads, so it starts with its
  settings and writes no defaults. The copy is idempotent: an existing same-version folder is not
  overwritten; concurrent callers share one promise (`singleFlight`); a LevelDB without the manifest its
  `CURRENT` names is dropped. Extensions load only in the Default profile's session, so other profiles report
  this category as skipped (a product boundary, not a copy failure).
- **Multi-profile.** The first selected source profile goes into Default; every later one gets an Aster
  profile named after it (reused by name on a retry) with its own space. Running out of profile slots is a
  per-profile skipped result, never a failed run.
- **Failure and concurrency.** Categories are independent; a failure is one category's result with a
  sentence. One import runs at a time: the second gets `busy` ("已经有一个导入在进行"). Worker tasks have a
  30 s deadline; a timeout fails only that category and the Import button is the retry.

## Differences from the reference browser

- Windows only: no macOS Keychain/AES-128-CBC path.
- Extensions are copied from the source profile instead of re-downloaded from a store; there is no store
  download, so the store's "30 s without an answer" path is replaced by the worker deadline. Manifest V2 is
  reported and skipped.
- Arc import brings spaces and their tabs; the reference browser also mirrors the whole sidebar into bookmark folders and
  maps space colours. That is not implemented here.
- Target profile selection is automatic (first → Default, rest → new profiles); there is no explicit
  target picker.
- Tabs open one window per source window; the reference browser opens windows inside a space of the chosen profile.

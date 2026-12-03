# Extensions (phase 1): what shipped, how it differs from Kaze, and what was verified

## Shipped

- `ExtensionManager` (`src/main/extensions/manager.ts`): installed / on / off / removed / pinned,
  persisted in `<userData>/extensions.json` with the atomic writer, restored at startup. "Off" is
  unload + recorded path, because Electron has no disabled state. A folder loaded unpacked is loaded
  from where it is; a store package from `<userData>/Extensions/<id>/<version>_0`.
- Session wiring (`src/main/extensions/host.ts`): `electron-chrome-extensions` 4.9.0 plus
  `electron-chrome-web-store` 0.13.0 on the browsing session only; the store library's `beforeInstall`
  is answered by one permission prompt in the shell, and `onInstallFailed` is surfaced.
- Local installs (`install.ts`, `package.ts`, `zip.ts`, `crx.ts`): Load unpacked, and `.crx` / `.zip`
  installs with CRX3 signature verification (header + proof by the id's own key) and in-process zip
  extraction that refuses traversal, damaged entries, encryption, unsupported compression and
  oversized manifests.
- Permission preview (`permissions.ts` + `ExtensionPrompt`): API permissions as ids (translated in
  the shell) and site access separately, with "all sites" collapsed exactly as Chrome's bubble does.
- Settings › Extensions (`extensions-settings.tsx`): list with name/version/on-off/pin/options/reload/
  remove, the two install buttons, an "installing…" line for store downloads and the last result.
- Five APIs the library has no backend for, answered from Aster's own stores
  (`src/main/extensions/{bookmarks,history,sessions,management}.ts`, `shims.ts`, and
  `src/preload/extension-shims.ts`): `chrome.bookmarks`, `chrome.history`, `chrome.topSites`,
  `chrome.sessions`, `chrome.management`, including their change events.
- Private isolation: the private session never gets the library, the preloads or a tab entry; closed
  private tabs are kept out of the list extensions read (and out of the new-tab page's list).

## Differences from Kaze

| Area | Kaze | Aster (phase 1) |
|---|---|---|
| Profiles | per-profile extension manager, extensions folder and session | one browsing session + one private session; profile support does not exist yet |
| Local installs | Library + Kaze's own `local-install.ts`, including reload and Edge Add-ons updates | Library for the store; own folder/file installs; no Edge store, no update channel for sideloaded packages |
| Bookmarks model | folders (bar/other/mobile) with UUID ids | flat, newest-first store: every link is under "Other bookmarks"; `chrome.bookmarks.move` is refused with a reason, and a folder-create is refused |
| Sessions | restores a closed tab *or window batch* exactly | restores one closed tab by url (re-creates it) and drops the entry; no windows |
| Toolbar | `browser-action-list` icons, popups rounded, pinned order | pinned order is recorded and shown in settings; no action-button strip is drawn yet |
| Store dialog | per-window `askDialog` with the extension's icon | one shell modal (settings-independent), same data |
| Shims | full `crx-shims` (tabs.group, tabGroups, proxy, webRequest auth, downloads, offscreen, sidePanel, debugger, identity, native messaging, DNR) | only the five APIs above; calls are checked against the caller's manifest in main |
| `storage.sync` | split into Electron's own sync area | untouched (`storage` comes from the library) |
| Extension windows | supported (`windows.create`) | refused with "Extensions cannot open new windows in Aster yet" |
| New-tab override | honoured | not implemented (Aster's own new tab always wins) |

## Patch porting

The two packages are pinned to exactly `4.9.0` / `0.13.0` and patched with `patch-package`
(`postinstall`), not forked into `vendor/`:

- **Why patch-package:** a `vendor/` copy would put ~400 KB of built third-party JavaScript into this
  repository and make updates a manual diff; the patches themselves are 62 and 213 lines and are
  reviewed as diffs. Pinned versions are required for patches to apply, and `.gitattributes` marks
  `patches/*.patch` as binary so a checkout cannot convert LF to CRLF and break them.
- **electron-chrome-extensions:** `hasListener`/`hasListeners` answer instead of throwing (extensions
  that probe before adding a listener stopped at that line); `tabs.onMoved/onAttached/onDetached/
  onHighlighted/onZoomChange` exist to add listeners to; `chrome.topSites` keeps a base implementation
  (ours) instead of replacing it with an empty stub. We did **not** port Kaze's ImageData icon path,
  rounded popups, downloads base, `storage.sync` or CRX own-URL resolution.
- **electron-chrome-web-store:** prefers Chromium's `net.fetch` (system proxy) over Node's; does not
  double-start an MV3 worker at launch; a listing icon that fails to download no longer aborts the
  install; `onInstallFailed` is reported (patch adds the callback and its type); the update check
  tolerates a missing `updatecheck`.
- **Licence:** the extension library is used under its `GPL-3.0` option, as Kaze does. This is a
  distribution consequence to decide before Aster is shipped under a proprietary licence (the
  library also offers a Patron licence).

## Verified (2026-12-03)

- `npm run typecheck` green; `npm test`: 1340 pass / 0 fail / 1 skip (baseline 1298 pass at the start
  of this lane; 42 new tests across manager state machine, package/CRX parsing, permission data,
  models and wiring).
- Runtime: built app (`npm run build` + `electron .`; not `electron-vite dev`) with
  `ASTER_TEST_HOOKS=1 ASTER_USER_DATA=<temp>` and CDP on `:9333`.
- Unpacked fixture installed through the prompt: the prompt carried real data
  (`bookmarks, history, topSites, sessions, management` + `tabs`), the row rendered as
  `Aster API Probe / 1.0.0 · 未打包 / 已启用 / 固定到工具栏 / 重新加载 / 移除`.
- From the extension's MV3 worker (CDP target): `chrome.bookmarks.getTree()` returned Chrome's tree
  with live links; `chrome.history.search` returned visited urls; `topSites` ranked them;
  `chrome.sessions.getRecentlyClosed` returned a closed tab; `chrome.management.getAll()` listed the
  fixture as `development` and later the store install as `normal`.
- Events arrived in the worker: `bookmarks.onCreated`, `sessions.onChanged`.
- Off/on/remove across restarts: `extensions.json` recorded the off state (path, name, version), a
  restart kept it off with no worker; enabling loaded it from the recorded path; removing cleared the
  record and the restart showed an empty list with no worker.
- Store: uBlock Origin Lite installed from `chromewebstore.google.com` via the page's Add button and
  the shell prompt (version `2026.1127.1828`), landed in `Extensions/<id>/`, appeared `fromStore`,
  its MV3 worker ran, it survived a restart, could be disabled (worker gone after restart) and
  re-enabled from disk, and Remove deleted its folder.
- Private: a private tab created through the app did not appear in `chrome.tabs.query({})` from the
  extension, and the private session has no extension preload or library at all.
- **Not re-observed after the final build:** a second store install attempt on already-visited store
  pages did not trigger `beginInstall` (the page's click handler produced no IPC), even though
  `chrome.webstorePrivate.getExtensionStatus` answered `installable` from the same page. The first
  install was complete through the same code path; the repeat attempt is recorded as unexplained
  rather than claimed working.

## Known limitations (phase 2 and later)

- DNR/ad-block integration, full `crx-shims` API surface, native messaging, `storage.sync` separation,
  importing an extension together with its settings.
- No toolbar action-button strip and no extension popup styling; pinned is state only.
- No `chrome.bookmarks.move`, no bookmark folders; sessions do not restore windows.
- `management.setEnabled` acts on the whole browser's extensions, not per profile (there are no
  profiles yet).
- A store install that never answers (no completion callback from the library) clears its "installing"
  line only when the extension loads or the install fails.
- `chrome.*` tab ids are Electron `webContents` ids, not Aster's tab ids; extensions and the app's
  renderer therefore use different numbers for the same tab.

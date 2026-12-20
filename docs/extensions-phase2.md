# Extension support — phase 2

Phase 1 shipped the manager, local and store installs, and five shimmed APIs. Phase 2 adds the
network surface (declarativeNetRequest and filter-list subscriptions), the rest of the extension APIs
that have a real backend here, native messaging, separate storage areas, toolbar buttons, and the
explanation for the store re-install that phase 1 recorded as unexplained.

Each row below is one commit on `99Gaoxiaoqi/lane-extensions`.

| Commit | Area |
|---|---|
| `e19477d` | declarativeNetRequest engine, rules and network-hook composition |
| `e3ac5d8` | subscription lists, worker compile, cached rules, counts |
| `a8dae7d` | tabs.group/ungroup, tabGroups, proxy, downloads, debugger, identity, offscreen |
| `9d007a5` | native messaging discovery and `storage.sync` separation |
| `561f96a` | extension buttons in the sidebar toolbar |
| `4eec8ad` | Web Store protected from content blockers (the re-install fix) |

## What changed, and why it is not a copy of the reference

Behaviour was derived from observation, not copied. Where this code
differs, the difference is deliberate:

- **DNR** is Aster's own engine over RE2 (`re2js`) and a linear URL-pattern matcher, not Ghostery's
  `@ghostery/adblocker`. Rules are compiled per extension into `<userData>/dnr/<id>.json` for dynamic
  and session rules; static rulesets are read from the package. Precedence is Chrome's: priority first,
  then allow < allowAllRequests < block < upgradeScheme < redirect < modifyHeaders, decided per
  extension. A rule RE2 refuses is dropped, never thrown, so one bad line cannot take an ad blocker's
  other rules down.
- **Network hooks compose in one installer.** Electron allows one listener per `webRequest` event, so
  the identity headers, extension header rules and the ad-blocker share `installAdblock`. Extension
  rules are consulted before the built-in blocker; an extension allow keeps the built-in blocker out.
- **Subscriptions** are fetched by main (`net.fetch`), compiled in a worker thread
  (`out/main/adblock-worker.js`), cached per list, indexed by host suffix and rebuilt only when a list
  changes. The user's hand rules and the subscription rules share one decision path. Default lists:
  EasyList + EasyPrivacy; EasyList China is opt-in. A failed refresh keeps the previous copy.
- **`chrome.downloads`** is the app's `download-store` plus the live items: pause/resume/cancel act on
  the live item, erase removes the row and never the file, open is gated on `downloads.open`.
- **`chrome.proxy.settings`** maps to the app's proxy settings and refuses a configuration it cannot
  apply (no `auto_detect`, no relative host) instead of approximating it into `system`.
- **`chrome.tabGroups`** uses the tab strip's groups. Chrome group ids are numbers; `g<n>` maps to
  `n`, and a persisted group keeps that id across a restart.
- **`chrome.debugger`** wraps `webContents.debugger` with per-extension ownership: attach, detach and
  sendCommand are refused for a tab another extension holds.
- **`chrome.identity.launchWebAuthFlow`** opens a window on the browsing session; `getAuthToken` is a
  stated refusal (it needs Chrome's own OAuth client).
- **`chrome.offscreen`** creates a hidden `BrowserWindow` restricted to the caller's own extension
  origin. `runtime.getContexts` merges those with Electron's own list.
- **`chrome.sidePanel`** is present and every call rejects with the reason: there is no side-panel UI.
- **Native messaging** is the library's own `runtime.connectNative`/`sendNativeMessage`, patched (see
  below). The host manifest must be `stdio`, name an absolute executable and at least one exact
  `chrome-extension://<id>/` origin.
- **Toolbar buttons** are one `<browser-action>` custom element per pinned extension with an
  `action`/`browser_action`/`page_action`; the shell preload bundles the element (the preload is
  sandboxed and cannot require a package at runtime), and main registers `crx://` on the shell's
  session so icons resolve in split layout.

## Patches to `electron-chrome-extensions` 4.10.0

`patches/electron-chrome-extensions+4.10.0.patch` is regenerated with
`npx patch-package electron-chrome-extensions`. The 4.10.0 upgrade keeps all 13 hunks: the winreg hunk
follows upstream's `path4` rename, and the `WOW6432Node` key that 4.10.0 dropped is restored by the
Windows lookup hunk. New hunks in this phase:

1. **`storage.sync` and `storage.managed` keep their own backends.** They were both aliased to
   `storage.local`; an extension's synced settings landed in the local store. Now
   `managed: (base && base.managed) || local` and `sync: (base && base.sync) || local`.
2. **`chrome.downloads` is kept.** The library spread no-op stubs over any existing `downloads`, which
   hid this app's implementation behind "not yet implemented". If the base has `download`, it is
   returned as is.
3. **Native host discovery on Windows.** The default value is read with `reg query <key> /ve` and taken
   as the first data row, so the localized name (`(Default)`, `(默认)`, `(Standard)`) and the console
   code page never matter. The row is split by its four-space columns, so paths with spaces survive;
   `REG_EXPAND_SZ` values expand environment variables. Lookup is HKCU, then HKLM, then the
   `WOW6432Node` view. Manifests are parsed with a BOM stripped; invalid manifests, missing hosts and
   spawn failures are logged to main, not only to the library's debug logger.

The existing phase-1 hunks (event listener bookkeeping, extra tabs events, `topSites` passthrough)
remain in the same patch.

## Verification (real window, CDP)

Profile: a fresh `ASTER_USER_DATA` directory; `--remote-debugging-port=9333`; a probe extension
(`aster-ext-fixture`) loaded through the test-hook folder path and pinned.

- **declarativeNetRequest.** The probe added a session rule blocking `banner.png`; a local page with
  that image was opened. The server logged `HIT /` and never the banner — the request was cancelled
  before the network. `getSessionRules()` returned `[1]`.
- **Subscriptions + counts.** With EasyList (51,307 rules) and EasyPrivacy (55,670 rules) compiled in
  the worker, a page embedding `pagead2.googlesyndication.com` and `securepubads.g.doubleclick.net`
  raised `blocked` from 1 to 4; the local server saw only the page request. Hand rules and list rules
  both count in the same counter the settings page shows.
- **Shims.** `ASTER_PROBE2` printed: DNR session rule present; `storage.sync` and `storage.local`
  holding different values; `tabs.group` creating group 1 ("Group", blue) and `tabGroups.get` reading
  it; proxy `system`; `downloads.search` answering; offscreen document created and reported by
  `runtime.getContexts`; `debugger.getTargets` answering; `sidePanel` rejecting with the stated reason.
- **Native messaging.** A host was registered under
  `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.aster.probe` (default value, Chinese locale),
  with a BOM-prefixed manifest whose `path` names a compiled `.exe`. `runtime.sendNativeMessage`
  returned `{ "pong": "hello", "argv": "chrome-extension://<id>/" }`, proving registry discovery,
  allow-list check, spawn and the length-prefixed protocol.
- **Toolbar.** After pinning, `extensions.toolbar()` returned the active tab's webContents id and the
  id; the shell DOM contained `button[is="browser-action"]` with `tab="3"`, title "Aster API Probe",
  class `no-icon` and fallback letter `A` (the fixture ships no icon).
- **Store installs, twice.** First uBlock Origin Lite 2026.1127.1828, then Dark Reader 4.9.135, both
  through the real store pages and the install prompt. The second attempt is the one phase 1 could not
  explain; it now works.

The repeat-install mystery: after the first install, uBlock Origin Lite was blocking the store's own
resources (`net::ERR_BLOCKED_BY_CLIENT` in the page console). The store page stayed visible but its
Add button no longer called `beginInstallWithManifest3` — no IPC ever reached main, which is exactly
what phase 1 observed. Chrome exempts the Web Store from extensions for this reason. `onBeforeRequest`
now passes Web Store requests through before extension DNR rules and the built-in blocker. The install
path also logs the id when a page asks, so "the page never asked" and "we refused" are distinguishable
in the log.

## Limitations

- **`chrome.actions` popups** are drawn by the library; the probe extension has no popup, so the popup
  window itself was not exercised in this run. Icon/badge/title rendering was.
- **`chrome.tabs` objects lack `groupId`.** The library builds them from webContents; `tabGroups`
  works and `tabs.group` takes effect, but an extension reading `tab.groupId` from `tabs.query` sees
  `-1`. A real tab manager would notice.
- **`tabGroups.onMoved`** never fires (groups are not reordered by extensions here).
- **`sidePanel`** is a stated refusal; there is no panel UI to open.
- **`identity.getAuthToken`** is a stated refusal (`launchWebAuthFlow` works).
- **DNR match reporting** (`getMatchedRules`) returns an empty list; per-rule hit counts are not
  recorded. `onRuleMatchedDebug` exists but does not fire.
- **DNR regex** is RE2 only; a rule using backreferences or lookaround is dropped. Static ruleset
  counts are not enforced at 30k (the cap exists per extension, not per profile).
- **Subscriptions** use the matcher's subset: EasyList compiled 51,307 rules and refused 28,659 lines
  (mostly unsupported options and cosmetic rules). Cosmetic filtering is not implemented.
- **Native hosts** must be executables (Chrome's rule); a `.cmd`/`.cjs` host fails to spawn (EFTYPE).
- **`chrome.windows`** still cannot create windows (the library's limitation), so `tabGroups` reports
  a single window id.
- **Private tabs** are invisible to every extension API, DNR and the ad-blocker's extension path; the
  built-in blocker still runs in the private session's own hook.
- **Ad-block counts are per run**, reset when the switch is toggled, and not per tab.

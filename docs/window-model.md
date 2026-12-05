# Window model: regular, private, Little Window

Status: design landed before the implementation (2026-12-05). This file is the contract the code
and the tests are checked against; it names what a window *is*, who may see it, and what survives a
restart.

## Kinds

Every `BrowserWindow` the app creates belongs to exactly one kind:

| kind | what it is | tabs | one per… |
|---|---|---|---|
| `regular` | the browser: sidebar, tabs, agent | many | launch, Ctrl+N |
| `private` | an incognito window: same shell, its own in-memory session | many | Ctrl+Shift+N |
| `little` | one page over what you were doing (Arc's Little Arc) | exactly one | a `target=_blank` link, a link from another app |

`kind` never changes. A Little Window is not "a regular window with one tab": the difference is what
the rest of the app is allowed to enumerate, not how many tabs it happens to hold.

## Registry

One `WindowRegistry` in the main process owns the set of windows, keyed by `BrowserWindow.id`:

```
add(kind, window)      → entry
remove(id)             → entry | undefined
get(id)                → entry | undefined
ofKind(kind)           → entries          // insertion order
regularWindows()       → entries          // ofKind('regular') only
mostRecentRegular()    → entry | null     // focus recency, last focused wins
touch(id)                                  // called on focus
```

- `regularWindows()` is the **only** enumeration used by extensions, agent tools, activity/history
  sinks and session save/restore. Private and Little windows are absent from it by construction, not
  filtered at each call site.
- Recency is tracked by `focus` events. `mostRecentRegular()` answers "where does a link go?" and
  "where does a Little Window's page go back to?".
- On `closed`, the entry is removed. Closing the primary regular window promotes the next most recent
  regular window to primary; if none remains the primary slot is empty.

A second map, `BrowserManager` by window id, holds the per-window tab model. Tab ids are allocated
from one process-wide counter so an id is unambiguous across regular windows (agent tools and the
activity database address tabs by id alone). Group ids stay per window.

## Session ownership

| kind | session | on disk |
|---|---|---|
| `regular` | the profile's session (shared default, `persist:aster-web` in split layout, `persist:aster-profile-<id>`) | cookies/profile data as today |
| `private` | `aster-private-<uuid>`, **no `persist:` prefix**, `cache: false` | nothing |
| `little` | the regular session for the page's profile (it is a page you are reading, not a private one) | cookies as any page |

- A private window's partition is created when the window is constructed and is never reused. All
  tabs in that window use it; every tab is marked `private`, which closes the existing history,
  activity, favicon, session-file and extension hooks. Closing the window clears its storage and
  cache, then drops the reference. Electron has no "destroy session" call, so clearing is the
  observable part; "no `persist:` prefix" is what guarantees nothing was written.
- Private windows get the proxy, browser identity and site-permission handlers, because a proxy the
  private window can walk around is worse than no proxy. They do not get extensions, DNR, adblock
  subscriptions' on-disk state, favicon storage, history, activity, downloads records, or the
  session saver.
- A Little Window is a regular page in the current profile's session. Its tab is not marked private
  and is not saved: the window is transient, not secret.

## What each surface may see

| surface | regular | private | little |
|---|---|---|---|
| agent tools (`list_tabs`, read/navigate/close) | yes | no | no |
| remote access tools | yes (its profile only) | no | no |
| extensions (tab list, DNR, side panels) | yes | no | no |
| history / activity / favicons | yes | no | no |
| session restore | yes | no | no |
| window restore (bounds) | yes | no | no |

"no" means the window is not in the enumeration at all. A filter that hides a private tab's title
after reading it has already leaked it.

## Opening things

`setWindowOpenHandler` is decided by a pure function, `routeWindowOpen(sourceKind, disposition,
newWindowTarget)`:

| source \ disposition | `foreground-tab` | `background-tab` | `new-window` / `other` | `save-to-disk` |
|---|---|---|---|---|
| regular | foreground tab, same window | background tab, same window | Little Window (default) or foreground tab | deny (unchanged) |
| private | foreground tab, same window | background tab, same window | foreground tab, same window | deny |
| little | navigate the single tab | navigate the single tab | navigate the single tab | deny |

- A private page may never route a popup into a regular or Little window: the popup inherits the
  private session only if it stays in the same window.
- A Little Window is one page; another page replaces it instead of opening a second tab.
- `newWindowTarget` is a behaviour setting (`little` by default, `tab` for people who want the old
  Chrome-like foreground tab). It only affects regular windows.
- The shell document's own links use the same function, so the market/update links cannot create a
  privileged `BrowserWindow` — they open a tab or a Little Window.
- Native Electron popups are always denied. OAuth pages that call `window.close()` are a known
  limitation of the view-based Little Window (recorded below).

## Links from another app and argv

- `launchTargets(argv, cwd, isFile)` is a pure parser: `http:`/`https:`/`file:` arguments pass
  through, switches (`-…`) are skipped until `--`, and a path that exists is turned into a `file:`
  URL. `appArguments(argv, defaultApp)` drops the executable (and the app path in development).
- First launch: targets are collected before `app.whenReady()` and opened once the browser is up.
- Second launch: `second-instance` parses that instance's argv and opens each target through
  `openFromSystem`. With no target it focuses the most recent regular window (restoring it if
  minimised), or creates one if none is open.
- `openFromSystem(url)`: if the new-window target is `little` and a regular window exists, a Little
  Window opens over it; otherwise the target becomes a foreground tab in the most recent regular
  window, which is created if necessary.

## Little Window

- Bounds: `littleWindowBounds(workArea, requested)` centres a 520×720 window on the display under
  the pointer, clamped to the work area (and to a minimum of 320×240). The page may request a size;
  it cannot request a position outside the display.
- One page, no sidebar, no agent panel. The renderer is its own document with a small header:
  the page title, "open in Aster", close.
- "Open in Aster": copy the Little Window's active URL into a foreground tab of
  `mostRecentRegular()`, focus that window, then close the Little Window. With no regular window
  one is created for the page.
- Not in the session file and not in the window-bounds file.

## Restore

`session.json` becomes a list of window snapshots (version 3):

```
{ version: 3, windows: [{ tabs, groups, activeIndex }, …], activeWindow: 0 }
```

The existing single-snapshot object (and older shapes) parse as one window, so an upgrade restores
what it always did. Only regular windows are written. On launch each snapshot gets a regular window;
an empty file gets one empty regular window. Window bounds are stored per regular window in
`window.json` using the same list-with-legacy-fallback rule; a window with no saved bounds
uses the default (or a cascade offset for windows created at runtime).

## Lifecycle

- Closing a window calls `browser.close()` (which saves that window's session if it is regular) and
  destroys the window. The agent process is *not* closed by a window: it is closed once, at
  `will-quit`, so closing a private or Little window does not end a running conversation.
- `window-all-closed` still quits on Windows/Linux. Every window kind counts.
- The application menu and the keyboard table are global; each action is delivered to the focused
  window's renderer. Each window owns its shortcut binding and its page views' binders.

## Known limitations

- Extensions (`chrome.tabs`, `chrome.windows`) still address the primary regular window only. Their
  view excludes private and Little windows, which is the security boundary; exposing every regular
  window to them is a follow-up.
- A Little Window cannot honour `window.close()` from the page (the popup is a tab view, not an
  opener-linked window). Sign-in flows that rely on it can be closed from the Little Window's ×.
- Window bounds are restored per regular window, but cascade placement of *new* windows is a fixed
  offset, not a remembered layout.
- Private windows share the shell UI; the agent panel is hidden, but the address bar, history menu
  and settings pages are the same surfaces (history reads exclude private pages).

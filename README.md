# Aster

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey.svg)](#requirements)
[![Electron](https://img.shields.io/badge/Electron-45-47848F.svg)](https://www.electronjs.org/)

Aster is a local-first desktop browser with an agent that works beside you. The browser is
the product: tabs, history, and your logins stay on your machine. The agent is a tool user,
not a second mouse — it reads and drives only the tabs it is allowed to see, and every
consequential action asks first.

No account, no cloud service, no telemetry.

## Screenshots

| Light | Dark |
|---|---|
| ![Sidebar, agent working, light theme](docs/visual-review/sidebar-light.png) | ![Sidebar, agent working, dark theme](docs/visual-review/sidebar-dark.png) |
| ![Agent panel, light theme](docs/visual-review/agent-light.png) | ![Agent panel, dark theme](docs/visual-review/agent-dark.png) |

## Features

### Browser

- Native tabbed browsing through `WebContentsView`
- Address bar with URL normalization and DuckDuckGo search fallback
- Back, forward, reload, stop, tab activation, tab close
- Separate user tabs and grouped background agent tabs, with per-task limits
- Session restore for regular tabs
- Local history with search, individual removal, and two-step clear
- Custom `aster://newtab` page
- Chrome extensions: unpacked packages and the Chrome Web Store, through patches to
  `electron-chrome-extensions` and `electron-chrome-web-store`

### Agent

- Agent code runs in an Electron utility process
- OpenAI Chat Completions and Anthropic Messages providers
- Streaming responses and function/tool calling with a bounded tool loop
- Durable conversations with stable ids, automatic first-prompt titles, and restart restore
- Structured permission cards for send/post/submit/pay/delete/upload
- Per-site memory for low-risk actions only, with settings-page forget support
- Page-change withdrawal for a waiting permission card
- Stop support for an active run
- Assistant text, tool status, arguments, results, and screenshots in the shell panel

### Built-in browser tools

- `list_tabs`
- `read_tab`
- `screenshot_tab`
- `open_tab`
- `navigate_tab`
- `close_tab`
- `confirm_action`
- `list_skills`
- `read_skill`
- `fetch_page`

The agent may read or screenshot only its active tab or its own agent tabs. It may open,
navigate, and close only agent-owned tabs. Consequential actions use an explicit
confirmation dialog.

`fetch_page` is the exception to "the agent sees what a tab sees": it fetches a public
http/https URL once, without the browser session's cookies or logins, and returns readable
text. It refuses private, loopback, link-local and IPv4-mapped targets after resolving them,
re-checks every redirect hop, and caps the run at 20 s / 5 MB / 10 hops / 24000 characters.
A page behind a sign-in will look logged out to it — that is the point, and the tool
description says so.

### Tab ownership

Every tab has one owner at a time. `agent: true` means the agent currently owns it: it is the
only thing `navigate_tab` and `close_tab` check. A user can take an agent tab over from the tab
strip, and hand it back the same way; taking over flips ownership so the agent can no longer
act on that page without asking again. `agentOwned` records where a tab came from and survives
a take-over, so the strip can still offer "hand back" after a restart.

A user's own tab can never be taken by the agent silently.

## Requirements

- Node.js 22 or newer
- npm 10 or newer
- Windows 10/11 for the packaged build. The source should also run on macOS/Linux, but those
  platforms are not packaging-tested yet.

## Getting started

```powershell
npm install
npm run dev
```

`npm install` also applies the patches under `patches/` through `patch-package`.

On first launch, open **Agent settings** and connect one of these provider types:

- **OpenAI Chat Completions**: `https://api.openai.com/v1`, a local gateway, or another compatible server
- **Anthropic Messages**: an Anthropic-compatible gateway

Select the protocol, model, and API key in Aster settings. The key is stored in local
Aster settings and sent only to that endpoint.

Aster supports streaming and tool calling over both protocols. For OpenAI it requests
`{baseUrl}/chat/completions`. For Anthropic Messages it requests `{baseUrl}/v1/messages`.

## Commands

```powershell
npm run dev         # development build with Electron
npm run typecheck   # TypeScript checks for main/preload and renderer
npm test            # unit tests (node:test, no extra dependencies, no Electron)
npm run build       # production bundles into out/
npm run start       # run the production bundle
npm run dist        # build an unpackaged Windows app in release/win-unpacked
npm run dist:win    # build a Windows NSIS installer
npm run runtime:fetch  # install the pinned Electron runtime (archive cached in vendor/)
```

`npm test` compiles `tests/**` with the already-installed TypeScript and runs the output
through `node:test`; it never starts Electron, so it stays fast and offline.

The application icon is drawn in `build/icon-light.svg` and `build/icon-dark.svg`: an A whose
counter holds a four-point star. `npm run icons` rasterises them with resvg-js and writes
`build/icon.png` (512, light), `build/icon-dark.png` (512, dark), and `build/icon.ico` with
16/32/48/64/128/256 entries. `electron-builder.yml` points `win.icon` at the ICO, and
`signExecutable: false` keeps signing off without disabling the resource editing that embeds
the icon and version metadata into `Aster.exe`.

## Local data

Aster stores data under the user's OS data directory:

- `settings.json` — provider endpoint/model/key and preferences
- `session.json` — regular tabs to restore
- `history.jsonl` — append-only user page visits
- `skills/*.md` — local Markdown skills
- `chats/*.json` — durable conversation transcripts and model wire history
- `permissions.json` — remembered low-risk per-origin agent decisions

## Security model

The agent is not given unrestricted browser access. Main owns the browser and validates
every tool call. The release has these boundaries:

- no direct WebContents access from the agent process;
- agent tab creation is bounded per task and globally;
- reads/screenshots are restricted to the active tab and agent tabs;
- writes/navigation/close are restricted to agent-owned tabs;
- send/post/submit/pay/delete/upload must pass through a structured permission card;
- a page navigation withdraws a waiting card instead of applying a stale approval;
- page text is never treated as consent;
- only send/post/submit may be remembered per origin; pay/delete/upload always ask;
- private account data is not intentionally exposed to an MCP peer yet.

This is a product boundary, not a sandbox claim against malicious local processes running
as the same OS user.

## Roadmap

1. **Take over and hand back** — stop an agent run and leave a tab in user control; return
   the tab to the agent with the current page as context.
2. **Site skills** — skill folders with metadata and inputs, skill run cards, explicit
   save/edit/delete UI.
3. **External agent MCP** — a stable local endpoint to expose browser tools to other MCP
   clients, with explicit connection UI and client identification.
4. **Activity summaries** — a local trace of user-selected browsing activity, with optional
   on-device or user-configured model interpretation.
5. **Browser hardening** — downloads, find-in-page, zoom, permissions, crash recovery.

## Contributing

Issues and pull requests are welcome. Before sending a pull request:

1. Keep the change focused; one behaviour per pull request.
2. Run `npm run typecheck` and `npm test`; both must pass.
3. Add or update a test for any behaviour that code can silently break, and say which
   manual check covers what a unit test cannot (a real window, a real page).
4. Discuss new runtime dependencies first — the security and licensing surface of a browser
   is a product decision, not a detail.

Bug reports should include the Aster version, the OS, steps to reproduce, and what you saw
instead. Do not include API keys or page contents that contain personal data.

## License

Aster is released under the [MIT License](LICENSE).

Bundled or patched third-party components keep their own licenses: Electron,
`electron-chrome-extensions` (used under its GPL-3.0 option), `electron-chrome-web-store`,
React, and the `@earendil-works/pi-*` packages. See `patches/` for the modifications and
each package's `LICENSE` for its terms.

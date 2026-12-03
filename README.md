# Aster

Aster is a local-first desktop browser with an agent that works beside you. It is a
clean-room implementation: it does not contain Kaze code, assets, names, branding, or
copied documentation.

Current status: **v0.1 working foundation**. The browser shell, isolated agent process,
OpenAI-compatible streaming tool calls, background agent tabs, local history, local
skills, settings, session restore, and Windows packaging are implemented. Larger product
areas are listed in [Roadmap](#roadmap).

## Run from source

Requirements:

- Node.js 22 or newer
- npm 10 or newer
- Windows 10/11 for the packaged build. The source should also run on macOS/Linux, but
  those platforms are not packaging-tested yet.

```powershell
npm install
npm run dev
```

On first launch, open **Agent settings** and connect one of these provider types:

- **OpenAI Chat Completions**: `https://api.openai.com/v1`, a local gateway, or another compatible server
- **Anthropic Messages**: an Anthropic-compatible gateway, such as a local OMP provider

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
```

`npm test` compiles `tests/**` with the already-installed TypeScript and runs the output
through `node:test`; it never starts Electron, so it stays fast and offline. Currently covered:
the SSRF/address rules and HTML-to-text of `fetch_page`, the remembered-permission store, and a
gate that every registered tool is actually named in the system prompt (a tool nobody is told
about is a tool nobody calls).

The application icon is drawn in `build/icon-light.svg` and `build/icon-dark.svg`: an A whose
counter holds a four-point star. `npm run icons` rasterises them with resvg-js and writes
`build/icon.png` (512, light), `build/icon-dark.png` (512, dark), and `build/icon.ico` with
16/32/48/64/128/256 entries. `electron-builder.yml` points `win.icon` at the ICO, and
`signExecutable: false` keeps signing off without disabling the resource editing that embeds
the icon and version metadata into `Aster.exe`.

## What v0.1 does

### Browser

- Native tabbed browsing through `WebContentsView`
- Address bar with URL normalization and DuckDuckGo search fallback
- Back, forward, reload, stop, tab activation, tab close
- Separate user tabs and grouped background agent tabs
- Per-task agent tab limits
- Restore regular tabs after restart
- Local history page with search, individual removal, and two-step clear
- Custom `aster://newtab` page

### Agent

- Agent code runs in an Electron utility process
- OpenAI Chat Completions and Anthropic Messages providers
- Streaming responses over both provider protocols
- Function/tool calling with a bounded tool loop
- Durable conversations with stable ids, automatic first-prompt titles, and restart restore
- Conversation list with new, open, rename, and delete
- Structured permission cards for send/post/submit/pay/delete/upload
- Per-site memory for low-risk actions only, with settings-page forget support
- Page-change withdrawal for a waiting permission card
- Typed browser RPC boundary
- Stop support for an active run
- Assistant text, tool status, arguments, results, and screenshots in the shell panel

Built-in browser tools:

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
A page behind a sign-in will look logged out to it - that is the point, and the tool
description says so.

### Tab ownership

Every tab has one owner at a time. `agent: true` means the agent currently owns it: it is the
only thing `navigate_tab` and `close_tab` check. A user can take an agent tab over from the tab
strip, and hand it back the same way; taking over flips ownership so the agent can no longer
act on that page without asking again. `agentOwned` records where a tab came from and survives
a take-over, so the strip can still offer "hand back" after a restart.

A user's own tab can never be taken by the agent silently.

### Local data

Aster stores data under the user’s OS data directory:

- `settings.json` — provider endpoint/model/key and preferences
- `session.json` — regular tabs to restore
- `history.jsonl` — append-only user page visits
- `skills/*.md` — local Markdown skills
- `chats/*.json` — durable conversation transcripts and model wire history
- `permissions.json` — remembered low-risk per-origin agent decisions

No Aster account or cloud service is required.

## Security boundary

The agent is not given unrestricted browser access. Main owns the browser and validates
every tool call. The first release has these boundaries:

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

## Clean-room boundary

Aster may be used as an architectural reference, but do not copy code, text, icons,
product names, release notes, or visual assets from Kaze or its packaged app. Only reuse
components with compatible licenses, and record their license and version in this
repository before adding them.

## Roadmap

The next implementation slices are ordered by user value:

1. **Fetch page without a tab**
   - HTTP text extraction with proxy support and size/time limits.
   - Explicit SSRF protections for link-local and private addresses.
2. **Take over and hand back**
   - Stop an agent run and leave a tab in user control.
   - Return the tab to the agent with the current page as context.
3. **Site skills**
   - Skill folders with metadata and inputs.
   - Skill run cards.
   - Explicit save/edit/delete UI.
4. **External agent MCP**
   - Stable local endpoint to expose browser tools to other MCP clients.
   - Explicit connection UI and client identification.
5. **Activity summaries**
   - Local trace of user-selected browsing activity.
   - Optional on-device or user-configured model interpretation.
6. **Browser hardening**
   - Downloads, find-in-page, zoom, permissions, crash recovery.
   - Profile/import decisions and Chrome extension compatibility are deliberately later.

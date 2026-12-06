# Aster

Aster is a local-first browser with an agent that works beside the user. This is a
clean-room implementation: it does not copy Kaze’s code, assets, names, or text. The
architecture below describes Aster’s own implementation.

## Principles

- **The browser is authoritative.** Main owns windows, tabs, navigation, login state,
  downloads, and browser permissions. The agent can only change the browser through
  typed tools.
- **The agent is isolated.** Agent/model code runs in an Electron utility process. A
  crash or hung model call must not take the browser down.
- **Agent work is visible.** Agent-created tabs are grouped, backgrounded, and labeled.
  The user keeps their current tab in front.
- **Destructive actions are explicit.** Sending, posting, submitting, paying, deleting,
  and uploading require a confirmation card. A page’s text is never permission.
- **Reading is cheap; interaction is expensive.** Prefer text extraction or a screenshot
  over opening a tab. Open tabs only to interact, sign in, or inspect visual layout.
- **No hidden browser takeover.** The user can stop a run, close agent tabs, and take
  over an agent tab at any time.

## Process model

```
Shell renderer ── typed IPC ──▶ Main ── typed IPC/RPC ──▶ Agent utility process
      ▲                           │ ◀──── browser tools ────┘
      └──────── events ───────────┘
```

- **Main** owns `BrowserWindow`, tab `WebContentsView`s, navigation, persistence, and
  confirms browser tool calls. Side-effect confirmations are structured shell cards;
  only send/post/submit may be remembered per origin, and a waiting card is withdrawn
  when its target page navigates.
- **Shell renderer** renders the window chrome, tab list, address bar, page container,
  and agent panel. It never touches web page DOM directly.
- **Agent process** owns provider calls, one conversation transcript, and tool schemas.
  It supports OpenAI Chat Completions and Anthropic Messages streaming with tool calls.
  It calls main through RPC; it has no direct Electron Browser API access.

## Overlays and site icons

Two things that must appear over a page live in main, because the shell's DOM is painted *under* every
`WebContentsView`:

- **Quick Look** (`main/quick-look-view.ts`, layout in `shared/quick-look.ts`): a link opened as a
  card over its page - a second `WebContentsView` in the same profile session. It grows from the link's
  box, the page behind steps back to 97% and is dimmed by a click-through stylesheet scrim, and two
  controls (Close, Open as tab) live in a tiny transparent view served from `aster://quick-look`. The
  card belongs to one tab: switching tabs, navigating that page, or closing it discards the card. Plain
  link clicks keep opening tabs unless Settings › Behaviour turns Quick Look on; the link menu always
  offers the row.
- **Site icons** (`main/favicon-store.ts`): `page-favicon-updated` names an icon, and the store fetches
  or decodes it, sniffs the format from the bytes, and writes `<sha256>.<ext>` under
  `<userData>/favicons`. The index maps an origin to that file, so the same image declared by many
  sites is stored once and an unchanged declaration costs no request. Limits are 400 origins and 24 MB,
  oldest first, and a file is deleted only when no origin names it. `aster-favicon://icon/<name>` serves
  the bytes; the shell and the generated history/bookmarks pages load them as images. Private tabs are
  never recorded.

## Engines

A conversation can run on more than one runner. An engine owns one model turn - wire format,
streaming, tool-call assembly, effort support - while the conversation owns the transcript, the tool
loop, the stop button and the queue. Two ship in the app; coding-agent CLIs join only when found:

| Engine | What it is | Models | Effort |
|---|---|---|---|
| `pi` | `@earendil-works/pi-ai` streaming adapters | the configured model plus what the provider's `/models` lists | declared per model; negotiated down to a supported level |
| `Direct` | Aster's own OpenAI Chat Completions / Anthropic Messages runner | the same provider list | none; the menu offers no effort it cannot send |
| `Claude Code` | the `claude` CLI as a subprocess | the aliases its `--model` accepts | none |
| `Codex` | the `codex` CLI as a subprocess | the ids its `--model` accepts | none |

A CLI engine is listed only when its command is on PATH and answers `--version`; otherwise it is
absent rather than a row that fails on first send. Its turns run through `claude -p`/`codex exec`,
one CLI session per conversation (`--session-id` then `--resume`, with a fresh session fed the full
transcript when resume is refused). Aster's tools reach it over MCP: the agent process serves its
browser tool list and executor on a loopback endpoint guarded by a per-process token, and
`mcp-bridge.js` translates that endpoint to the stdio protocol the CLI speaks.

Model discovery is a look, not a dependency. `listModels()` asks the provider's `/models` (five-minute
cache, eight-second timeout); a failure leaves the configured model in place. A model the build does
not know inherits its effort levels from the closest known relative (same first family token, then
longest shared prefix), unless the provider declared them.

Switching is refused while a reply is running. The new engine receives the same wire history (trimmed
to its budget), so the chat record and the transcript stay single: the switch appears as a divider in
the one transcript, never as a second conversation. Each chat stores the engine, model and effort it
used last; the engine catalog, queue and negotiated-effort flag travel with every `AgentState`.

Messages typed during a reply are queued in the agent process. "Send now" aborts the current reply,
keeps what it already wrote, answers the promoted message, then drains the rest in order. The
composer draft (text, images, quoted tabs, skill, scroll position) lives outside the panel component
so hiding the panel is not a data-loss operation. Draft image bytes live under
`<userData>/draft-media/<chatId>/`; the draft stores their paths, and deleting the conversation
deletes the folder.

Settings › Agent › Models can point non-conversation work at its own engine+model. Save-as-skill
uses the background choice (an empty or stale one follows the conversation); translation is not
wired to it.

After a reply that finished normally, the background model may rewrite the notes of the sites that
run worked on (`agent/site-learning.ts`). It reads only that run's own transcript — four tool calls
or one failed call at least — and never the person's browsing history; only what is true for anyone
using the site is kept. Notes live in ordinary site skills, each confirmed line dated, lines
unconfirmed for 90 days dropped. A day's spend is guarded at 3M estimated tokens, changes are
serialised per skills folder, and Settings › Agent › Models has the on/off switch. Suggested
unattended jobs wait beside the skills in `.site-jobs.json` and are listed on Activity's overview;
their executor is not wired yet.

A conversation can branch from any reply: the new chat is a copy of the transcript and wire history
up to that turn, with the source's engine, model and effort, and the original is left untouched. The
two lists are paired message by message (`agent/chat-branch.ts`) because a turn with tools appends an
assistant call, its results, and sometimes a screenshot's extra user entry, so a cut at the same index
in both would split a turn. Engines receive the whole history per turn, so a branch is the same
operation for every runner; a CLI engine's session is keyed by conversation id, so the branch starts a
fresh session rather than resuming one that still contains the history after the cut.

## Data flow

1. The shell sends a prompt through `agent.prompt`.
2. Main forwards it to the agent process.
3. The agent streams assistant deltas and tool-call progress as events.
4. Browser tools go back to main through `BrowserApi`.
5. Main validates and executes them against real tabs, then returns a typed result.
6. Main relays events to every renderer.

## Tool contract

The first built-in tools are deliberately narrow:

| Tool | Purpose | Side effects |
|---|---|---|
| `list_tabs` | Enumerate tab metadata | none |
| `read_tab` | Extract visible text and metadata | none |
| `screenshot_tab` | Inspect visual layout | none |
| `open_tab` | Open a background agent tab | tab creation |
| `navigate_tab` | Reuse an agent tab | navigation |
| `close_tab` | Clean up an agent tab | tab close |
| `confirm_action` | Ask before a consequential action | user decision |

Later tool families are additive: fetch-page, site skills, activity recall, downloads,
and external-agent MCP.

## Browser resource limits

Agent tab groups are bounded independently from user tabs. This keeps a runaway script
from opening hundreds of renderers. The first implementation uses:

- 12 open tabs per task group;
- 24 total agent-owned tabs;
- a global queue for creating agent tabs;
- automatic rejection with guidance to reuse or close tabs.

## Persistence

- `settings.json`: provider configuration and browser preferences.
- `session.json`: open tabs and the active tab for restoration.
- `chats/*.json`: durable conversation transcripts and provider-neutral wire history.
- `history.jsonl`: append-only user page visits.
- `permissions.json`: remembered low-risk per-origin agent decisions.

Secrets stay on disk under the OS user account in the first release. A later milestone
moves provider tokens behind the operating system credential store where available.

## Extensions

Chromium extensions run in the browsing session and nowhere else.

- `electron-chrome-extensions` answers the `chrome.*` APIs it can (tabs, windows, actions,
  context menus, notifications, cookies, webNavigation) and `electron-chrome-web-store` installs,
  loads and updates Chrome Web Store extensions. Both are pinned versions with local patches
  (`patches/`): the shim's APIs must be registered before the library freezes `chrome`, event
  listeners must be able to answer `hasListener`, and a stopped MV3 worker must not be started twice
  at launch.
- `src/main/extensions/` owns the rest: the state machine (`extensions.json`: on/off, pinned, loaded
  unpacked; Electron has no disabled state, so "off" is unloaded plus a recorded path), package
  inspection (zip/CRX3 with signature verification), permission previews, and the five APIs the
  library has no backend for - `bookmarks`, `history`, `topSites`, `sessions`, `management`.
- A shim preload (`src/preload/extension-shims.ts`) defines those five APIs in extension contexts and
  routes calls to main, where the app's own stores answer. Main checks the caller's manifest again;
  the preload's gate is a convenience.
- **Private tabs are outside all of it.** The private session is never given the library, the
  preloads or a tab entry, so an extension cannot list, read or drive a private page. Its closed
  tabs are kept out of the recently-closed list that extensions read.
- Pinned is a recorded toolbar order; this build records it and shows it in settings but does not
  draw an action-button strip yet.
- Not yet: declarativeNetRequest/ad-block integration, native messaging, `storage.sync` separation,
  extension windows, and importing an extension with its settings.

## Non-goals for v0.1

- profile import
- remote/cloud synchronization
- paid or hosted services

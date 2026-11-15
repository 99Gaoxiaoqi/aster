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

## Non-goals for v0.1

- Chromium extension support
- profile import
- Chrome Web Store compatibility
- remote/cloud synchronization
- paid or hosted services

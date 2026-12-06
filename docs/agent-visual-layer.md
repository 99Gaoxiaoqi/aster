# Agent visual layer

What an agent run shows while it works, why it is built the way it is, and what is not verified yet.
Clean-room: the behaviour is aligned with Kaze's, the code and copy are Aster's.

## The one extra native layer

A tab is a `WebContentsView` painted above the window's DOM, so no renderer UI can appear over a page.
The budget for this lane was **one more `WebContentsView` per window**, which forced the split:

| Surface | How it is drawn | Why |
|---|---|---|
| Dock (step, Stop, Take over, Hand back) | `main/agent-overlay-view.ts`: a transparent view exactly as wide as the pill, served from a data URL | It needs buttons, so it needs native input. Its width is measured by its own page and the manager places it with `dockRect()`. |
| Edge glow | `main/agent-page-view.ts`: a user-origin stylesheet plus an `html[data-aster-agent-edge]` attribute | No click is blocked, no extra view, and the glow follows the page's own rounded corners. |
| Pointer | The same page view: an isolated-world `#aster-agent-cursor` element animated with the Web Animations API | It must be visible anywhere on the page. A view at that position would be a second native layer and would still steal its own clicks. |

`AgentOverlayView` never takes the keyboard: a click that focuses it hands focus back to the page.
It is hidden for a full-screen window, a minimised window, a hidden window, `setPageHidden()`, Quick
Look, and the selection card. One entry point (`BrowserManager.refreshAgentOverlay`) recomputes the
answer from tab, presence, run step and layout, so a tab switch, a presence change, a tool step, a
resize and a card opening cannot disagree.

## Run step and presence

`main/agent-run.ts` records the run's step from the browser calls the agent actually makes
(`AgentHost.activity`), not from the transcript. It keeps the last tab a call acted in, so the dock
stays on that page between calls instead of blinking off. `shared/agent-visuals.ts` decides what the
dock and edge say; `shared/agent-presence.ts` remains the only per-tab state machine.

A permission card moves its tab to `input:request`; resolving it moves the tab back with
`input:answer`. Remote/external sessions report tab-scoped tool calls through `RemoteTools.activity`,
so presence — and therefore the edge and dock — also follows an outside client. Nothing in that path
activates a tab or focuses the window, so background work does not steal the foreground.

## Pointer

`main/agent-pointer.ts` wraps `webContents.debugger.sendCommand` and reads only
`Input.dispatchMouseEvent` points. A press waits at most 140 ms for the arrow to arrive; shifts and
text leave it where it is. Points are stored per tab, shown only on the active page while the agent
holds the tab, and restored when the tab comes back. A user's pointer on the arrow (or a press)
dismisses it until the agent moves again. Child-target sessions are ignored: their coordinates are
their own frame's.

## Notifications

`main/agent-notifications.ts` has two notes, both without an Allow button:

- a permission card or page question appears on a window that is not in front;
- a reply that ran at least 20 s finishes while the window is not in front.

A card's note closes when the card does. Clicking a needs-you note restores/focuses the window,
activates the tab and re-sends the card; clicking a done note brings the window forward and opens the
agent panel. Windows toasts are attributed through `app.setAppUserModelId('dev.aster.browser')`.

## Run tabs offer

`shared/agent-run-tabs.ts` filters run-opened tabs by three facts: still open, still the agent's, not
pinned. The offer is attached to the reply id and drawn under that reply. Closing is one call across
windows; the answer carries the restorable urls and the renderer offers the normal toast Undo, which
reopens them in order. Keeping only dismisses the offer.

## Sub-agents

`agent/subagents.ts` runs helpers from injected turn/tool functions, so the agent process owns the
engine and model choice (`agentModels.subagent`, following the conversation when unset). Limits:
4 tasks per call, 3 at once, 10 rounds per helper. Each helper gets a fresh history, its own
`conversationId`, browser/web/skill tools but not `delegate`, `confirm_action` or settings; its
`open_tab` calls are forced into a `Helper · <name>` group. Progress is written into the tool
message's `details` on every step and pushed as a normal agent state update; each helper has its own
AbortController and its own Stop row in `tool-row.tsx`.

## Differences from Kaze

- Kaze draws the edge in a separate transparent window and the pointer in a tiny view of its own.
  Aster's one-view budget puts both on the page; the dock is the only native addition.
- The dock's controls are links to `aster://agent-overlay/...` answered by main, like Quick Look's
  controls, rather than a preload-backed page.
- No pulse and no separate reduced-motion branch for the edge: one 150 ms fade, omitted when the page
  asks for reduced motion.
- The run-tabs offer and the sub-agent limits match Kaze's numbers; the wording and implementation
  are Aster's.

## Known limitations

- Runtime observation (`npm run dev` + CDP) is the coordinator's; the dock's `aster://` link
  navigation, the glow over real sites and the notifications have unit coverage but no window run
  here.
- Aster's built-in browser tools do not click or type yet, so the cursor has no built-in producer.
  It follows any CDP `Input.dispatchMouseEvent` (external debugger, extension, a future click tool).
  Remote access's current tool set has no click either, so remote sessions light the edge/dock but
  never the pointer.
- Presence for remote clients is wired only for calls that name a tab; `open_tab` does not raise a
  transient presence for the tab it creates.
- A CLI engine can call `delegate` over MCP, but that path has no per-helper progress or stop: those
  need the agent process's tool message, which the CLI's own session does not stream.
- Helper histories are not context-trimmed; a helper that opens many screenshot-heavy pages can grow
  its own turn history.
- The dock's page is built when the view is first needed; changing the interface language afterwards
  leaves that window's dock in its old language until the window is reopened.

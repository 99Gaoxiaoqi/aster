# Aster handoff

This document is the continuation brief for a new development session.

## Project

- **Path:** `D:\work\aster`
- **Repo branch:** `main`
- **Latest commit:** `4b6b1a2 fix(tabs): a load that fails after the window closed no longer throws inside its own catch`
- **Tag:** `v0.42.1  tag-obj 65b8cd6ed0e722980e5e44313db034548107b390   commit 4b6b1a2ab45191dae0a0f790f4f8b6fdb19d82b3`
- **Working tree:** three lanes in flight (2026-11-20, updated 18:20): (1) the selection-bar wiring + newtab renderer-entry lane holds the uncommitted work in browser-manager.ts / preload / main index / chrome.tsx / bridge.ts and the newtab-* files; (2) a contract/alignment lane (the .zcode plan) has landed `src/shared/ipc.ts` + `tests/ipc-contract.test.ts`; (3) this session closed four disconnected channels on top of both — see the table below for which rows are now fixed and what still waits on lane 1's files. Baseline at session start: typecheck green, 1031 tests / 1030 pass / 1 fail (unwired-modules on selection-bar-model.ts, lane 1's next import) / 1 skip. Baseline after this session: typecheck green, build green, 1035 tests / 1033 pass / same 1 fail / 1 skip.
- **Product:** local-first Electron browser with an embedded browser tool-calling agent
- **Clean-room rule:** Aster is inspired by Kaze’s behavior, but must not contain Kaze code, assets, text, names, branding, or copied documentation.

## Disconnected channels (2026-11-20 source audit, verified line by line; statuses updated 2026-11-20 ~18:20)

Modules that exist, tested, but whose last hop is missing. Each was verified by grep against the
actual wiring point, not by reading a gap list. Fix order and the contract-layer plan live in the
alignment plan; this table is the fact record.

| Break | Evidence | Status |
|---|---|---|
| Pins list never reaches the renderer | `pins.tsx:50` calls `api.list()`, preload exposes only add/remove (`preload/index.ts:242-245`), no `aster:pins:list` handler exists — the component throws on every mount | **Fixed by lane 1** (handler at index.ts:1389, preload list, contract PIN_LIST/ADD/REMOVE) — layer 3 unverified (needs a real window: pin a page, reopen the app, click the pin) |
| CPU banner never receives events | `CpuBanner` mounted (`App.tsx:139`) and `aster:cpu:watch` handler exists (`index.ts:1481`), but no production code calls `life.watchCpu` | **Fixed this session**: `CpuBanner`'s effect now calls `life.watchCpu()` (the one consumer starts the one producer); `tests/cpu-wiring.test.ts` pins all three hops — layer 3 unverified (needs a real hot page: ~15 s to alarm, ~5 s to clear, second alarm on re-spike) |
| Search suggestions unreachable | `chrome.tsx:479` reads `window.aster.search` (optional), preload has no `search` key, no `aster:search:suggest` handler; the address bar silently shows history only | **Fixed by lane 1**: channel born as `aster:suggest:query` (`suggest.query`, not `search.suggest` — the bridge rename comment in bridge.ts explains why), handler in index.ts:1441 with timeout + []-on-failure; migrated onto the contract this session — layer 3 unverified (needs network: type in the address bar, see engine rows under history rows) |
| Zoom not in the action table | `zoom:in/out/reset` in the `ActionId` union (`actions.ts:49-51`) but absent from `ACTIONS` (79-134) — unbindable and unlisted in the palette, though palette cases exist (`command-palette.tsx:223-230`) | **Fixed this session**: three rows in ACTIONS (Ctrl+= / Ctrl+- / Ctrl+0), in/out in RENDERER_ONLY citing `zoom:step`, reset maps to the real channel; `tests/action-table.test.ts` pins required ids, keywords (放大/缩小/缩放) and the exact keys — layer 3 unverified (needs a real window: press Ctrl+= on a page, watch the page grow) |
| Imported history invisible | appended to `history-imported.jsonl` (`index.ts:1288`) but `HistoryStore` never reads it — import "succeeds", nothing appears | **Fixed this session**: `historyListRows` merges the live store with `loadImportedHistory` via `mergeForHistoryList`; both `aster:history:list` and the `aster://history` page draw it, imported-only rows carry `id: null`; `suggest` stays on the raw store. `tests/history-list-wiring.test.ts` pins the list path and the address-bar exclusion — layer 3 unverified (needs a real import: import Chrome history, open `aster://history`, see the rows) |
| Agent presence with no consumer | `aster:agent:presence` channel + preload exposure exist, zero renderer consumers — no agent mark on tab rows | **Fixed this session**: App reads the opening snapshot and applies `presence` events through `applyPresenceSnapshot` (stale seq dropped); `TabRow` draws the state word; take-over/hand-back send `user:takeover`/`user:release`. `tests/presence-consumer.test.ts` — layer 3 unverified (needs a real agent run: watch a tab row while it works) |
| Scheduler unwired | `scheduler.ts` (208 lines, tested) has no importer; `schedule-view.tsx:40` reads `window.aster.scheduled`, which preload does not expose — the settings page shows "read failed" forever | **Fixed this session**: `ScheduledStore` persists `scheduled.json` and computes `nextAt` on read with `nextOccurrenceAfter`; four channels, preload `scheduled`, view reads it and reports a refused spec. `tests/scheduled-store.test.ts`, `tests/schedule-wiring.test.ts` — layer 3 unverified (needs settings page: add a task, reopen, see it). Tasks are stored and dated; **no executor runs them yet** — the page answers "what/when", not "did it run" |
| Skill recorder unwired | `skill-recorder.ts` (244 lines) has no importer; `skill-recorder-panel.tsx:24` reads `window.aster.skill` — record always reports failure | **Fixed this session**: `SkillRecorderSession` + `aster:skill:record` (start/stop/cancel/state), preload `skill`, panel reads the opening state and broadcasts each step. The production step source is navigation (`recordingSink` → `go` steps); clicks and typing are not captured yet. `tests/skill-recorder-wiring.test.ts` — layer 3 unverified |
| Page hang unwired | `page-hang.ts` state machine has no importer; no `unresponsive`/`responsive` listener anywhere in main | **Fixed this session**: `browser-manager` listens to both events, drives `page-hang`, broadcasts the dialog after `HANG_GRACE_MS`, and closes the tab on "stop"; `PageHangPrompt` shows it above the page and answers via `aster:page:hang`. `tests/page-hang-wiring.test.ts` — layer 3 unverified (needs a real hung page) |
| No application menu | zero `setApplicationMenu` in the repo; `menuRuntime` (browser-manager.ts:73) serves only the tab context menu | **Fixed this session**: `buildAppMenuTemplate` (文件/编辑/视图/历史/帮助; ACTIONS ids only, no accelerators so the keyboard layer owns the keys) installed in `createWindow`, rows sent on `aster:action`. `tests/application-menu.test.ts` — layer 3 unverified (needs a real window: File > New tab) |

## Run/build

```powershell
cd D:\work\aster
npm install
npm run typecheck
npm run dev
npm run build
npm run dist
```

Current packaged unpacked build is at:

```text
D:\work\aster\release\win-unpacked\Aster.exe
```

## Architecture

Three boundaries matter:

1. **Main owns the browser.** Windows, tabs, navigation, sessions, persistence, permission cards, and tool execution live in `src/main`.
2. **Agent runs isolated.** Model/provider code and conversation state live in `src/agent`, running in an Electron utility process.
3. **Renderer is chrome.** React UI mirrors browser state through typed IPC and never reaches into web page DOM directly.

Key files:

- `src/main/index.ts` — app lifecycle, internal `aster://` pages, IPC registration.
- `src/main/browser-manager.ts` — tabs, agent-owned tabs, tool operations, permission cards.
- `src/main/agent-host.ts` — RPC bridge between main and the agent utility process.
- `src/agent/index.ts` — model protocols, streaming, tool schemas, chat runtime.
- `src/agent/chat-store.ts` — durable chat records.
- `src/main/history-store.ts` — local history.
- `src/main/permission-store.ts` — remembered low-risk per-origin grants.
- `src/main/skills-store.ts` — local Markdown skill storage.
- `src/preload/index.ts` — typed `window.aster` bridge.
- `src/renderer/src` — React shell, agent panel, settings/history UI.

Docs to read first:

- `README.md`
- `ARCHITECTURE.md`

## Current capabilities

- Native tabs through `WebContentsView`.
- Address bar, navigation, reload/stop, history page, session restore.
- Agent tabs are background tabs grouped by task, bounded per task and globally.
- Agent reads/screenshots only the active tab or its own agent tabs.
- Agent can open/navigate/close only its own tabs.
- Provider protocols: OpenAI Chat Completions and Anthropic Messages.
- Streaming and tool calling are implemented for both.
- Durable conversations with stable chat IDs and restart restore.
- Conversation list with new/open/rename/delete.
- Structured `confirm_action` permission cards.
- Low-risk per-origin actions may be remembered; pay/delete/upload always ask.
- Waiting permission cards are withdrawn if the target page navigates.
- Local Markdown skills can be listed/read by the agent.
- Local history supports search, individual deletion, and clear.

## Provider configuration

The current local Aster settings point at the OMP `jlcops` provider:

- Protocol: `anthropic-messages`
- Base URL: `https://claude.jlcops.com/api`
- Model: `deepseek-v4.1-flash`

Provider settings are stored locally in:

```text
%APPDATA%\Aster\settings.json
```

Do not commit API keys or paste the key into tickets/docs.

## Data locations

Under `%APPDATA%\Aster`:

- `settings.json` — provider and preferences
- `session.json` — browser tab restore
- `history.jsonl` — local browsing history
- `skills/*.md` — local skills
- `chats/*.json` — durable conversations
- `permissions.json` — remembered low-risk grants
- `extensions.json` — which extensions are on, off, pinned, or loaded from a folder
- `Extensions/` — packages installed from the Chrome Web Store or from a file

## Verification conventions used so far

For each feature:

1. `npm run typecheck`
2. `npm run build`
3. Launch the app with:
   ```powershell
   env --unset=ELECTRON_RUN_AS_NODE npx electron . --remote-debugging-port=<port>
   ```
4. Use CDP/Runtime evaluation or the app IPC bridge to drive the actual UI.
5. `npm run dist` before handing off a milestone.

The host environment may set `ELECTRON_RUN_AS_NODE=1`; unset it when launching Electron or it starts as plain Node.

## Completed commits

```text
de7eaa4 Add structured permission cards
62c7895 Add durable agent conversations
38a3d18 Add local history library
db6c842 Add Anthropic Messages provider support
20b0778 Initial Aster browser-agent foundation
```

## Next milestone

Implement `fetch_page` without opening a tab.

Requirements:

- Agent tool named `fetch_page`.
- HTTP/HTTPS only.
- No cookies and no logged-in browser session.
- 20 second timeout.
- Maximum response body around 5 MB.
- Maximum redirect depth around 10.
- Validate every redirect target before following it.
- Block link-local and private-network targets to prevent SSRF:
  - `127.0.0.0/8`
  - `10.0.0.0/8`
  - `172.16.0.0/12`
  - `192.168.0.0/16`
  - `169.254.0.0/16`
  - `fe80::/10`
  - IPv4-mapped IPv6 equivalents
- Convert HTML to useful readable text.
- Return title, final URL, content type, text, and whether text was truncated.
- Prefer this tool over opening tabs for public pages.
- Keep `open_tab` for interaction, login-gated pages, and visual layout.

After that, the roadmap is:

1. Take over / hand back
2. Site skills UI, metadata, inputs, and run cards
3. External agent MCP server
4. Activity summaries
5. Browser hardening: downloads, find-in-page, zoom, permissions, crash recovery, favicons
6. Packaging polish: icon, NSIS verification, signing/update strategy

## Known gaps / cautions

- **A layout box that hosts a native view must allocate space, never claim all of it.** The page is a
  `WebContentsView` drawn above the DOM, so its container decides what is visible. `.page` was written
  `height: 100%`, which means "I take the whole column": when the find bar was added as a sibling above
  it, the page still filled `.page-wrap`, the native view kept its full rect, and the bar rendered
  underneath it - present in the DOM, absent on screen. It works now because `.page-wrap` is a flex
  column and `.page` is `flex: 1; min-height: 0` (the `min-height` matters: a flex item defaults to
  `auto` and will not shrink below its content). **Use flex/grid distribution for anything overlayed by
  a native view, and treat `height: 100%` as a claim of exclusivity.** This is the third time today that
  something was correct in code and invisible on screen, after `shortcuts.ts` never being called and the
  modal overlays painting under the page. Logic errors fail a test; invisibility fails nothing.
- Verification is typecheck/build/`npm test` plus manual CDP. The 22 tests cover pure logic only: nothing that needs a window, a page, or the network.
- **Take-over / hand-back was exercised in a real window**: an agent tab showed `Agent` + take-over, taking it over produced `我的` + hand back and moved it out of the agent group, and handing back restored all three. **The failure path was never produced** - the error shown on the row has only code behind it.
- **`fetch_page` is verified end to end, with a caveat about what "unprompted" means.** Three runs whose prompt named no tool chose `fetch_page` and the tab count stayed 1; one of them also tried `read_tab` first, was refused, and switched. The returned object was seen in full: `{"title","finalUrl","contentType","text","truncated":false}`. The evidence is in `%APPDATA%\Aster\chats\*.json` - the tool name and status the product writes itself, not the model describing itself. The caveat: those prompts also said "do not open a new tab", which removes `open_tab` from the running before the model chooses, so this proves it can *find* `fetch_page` when opening a tab is off the table, not that it prefers it when nothing is said.
- **Tool-call ground truth lives on disk**, at `%APPDATA%\Aster\chats\*.json` (`toolName`, `status`, result text). Two people spent an hour building workarounds for "the UI does not show the tool name" before anyone opened that file. When a fact seems unobservable, ask who writes it down before asking for a new observation surface.
- **Tool cards are now readable from the accessibility tree**, verified in a real window: the `tool-head` group's accessible name is `fetch_page (fetch_page, done)` - the on-screen label, the exact tool name from the message data, and the status. Which tool ran no longer has to be inferred from the model's own account, by anyone.
- **Visual quality is asserted by numbers, not by looking.** `node scripts/style-metrics.mjs` counts radii, font sizes, gradients, backdrops, keyframes, hex literals and spacing. After the chrome pass: radii 16 kinds -> 4, font sizes 8 -> 3 (12/13/15), gradients 6 -> 0, backdrop 1 -> 0, keyframes 1 -> 0. **No agent in this project can read an image**, so "does it look right" has never been answered by anyone - only "is it fewer, more consistent values". If a human is available, look at it; that is the one check nothing here replaces.
- Hex literals went from 94 to 75 as the repeated translucent whites became tokens; `999px` survives on exactly three things (the agent toggle, the permission tag, the scrollbar thumb).
- **Spacing, measured in outlier declarations rather than in "kinds", because kinds hide the work**: `gap` outliers 7 -> 0 (on the ladder, plus the two named rhythms for the permission panel and the list rows); `padding` outliers 33 -> 32, i.e. the odd values were evened out but most are still off the ladder; `margin` 15 -> 15, untouched. Only the first of those three is finished.
- **Still open from that pass**, with enough detail to act on:
  - `999px` is down to three uses: `.agent-toggle`, `.permission-kind`, `::-webkit-scrollbar-thumb`. All three are defensible; if one more appears, it is drift again.
  - Spacing has 20 distinct lengths, but **two of them are a system nobody named**: `gap: 7px` appears only in the permission panel (5 places) and `gap: 9px` only in list rows (3 places), with no exceptions. Give them names (`--panel-gap`, `--row-gap`) rather than collapsing them - flattening both into one value would erase two different rhythms that are currently consistent. `.markdown` uses `em` so it scales with code font size; leave those alone.
  - The eight `gap` values that are genuinely adrift, and the seven `padding` ones, are listed with target values in the channel; applying them gives `gap: 4/6/7/8/9/12`. Do it in one pass - half a scale reads worse than none.
  - 94 hex literals against 21 variables; the most repeated translucent whites collapse into two tokens.
  - `.bubble` no longer describes what it renders (a quoted line, not a bubble). Rename, or leave a comment saying why the border-left is there - otherwise the next person reads it as decoration.
- **The take-over failure path is now observed**, on a packaged build. With `ASTER_TEST_HOOKS=1` the debug button reads `debug: 触发接管失败` and its row shows `The requested tab has closed.` - the error the main process actually threw, rendered where the row lives. With the variable unset the same build has no `debug` text anywhere in the accessibility tree (0 hits) and that layer has two buttons fewer, so "off by default" is a count, not an impression. The hook is the same call as `takeOver`, so the failure takes the same path a real one would.
- ~~`truncated` carries two meanings.~~ Fixed: `status` now carries the HTTP status of the page actually read, and `truncated` means only that the body was cut. Six tests pin the separation, including a clipped 404 that must say both.
- **The single-instance guard lacks a `return`, and that is a latent risk, not a defect.** `if (!gotSingleInstance) { app.quit() }` continues executing until the process actually exits. Measured on the packaged build: starting a second copy leaves the process count unchanged and exits with code 0, so nothing is visibly wrong today - the code between `quit()` and exit is module-level assignment with no window created. It becomes a real bug the moment someone adds anything with a side effect in that gap. Not fixed, because a change there could not be shown to fix anything.
- **Runtime verification of "which tool did the model call" needs product-side logging.** Until a tool call leaves a readable trace (name + args + result) or card names reach the accessibility tree, every such answer depends on the model describing itself.
- `fetch_page` does not defend against DNS rebinding (validation and connection are two steps; Node's fetch offers no hook to pin the resolved address). Its redirect path has no end-to-end run, only the code path.
- **Packaging now works on this machine**, from `D:\work\aster`: `npm run dist:win` exits 0 in ~95 s and produces `release\Aster Setup 0.1.0.exe` (116.8 MB) and `release\win-unpacked\Aster.exe` (238.5 MB). The unpacked build launches and spawns its processes.

  **The installed app will report itself as Electron, not Aster.** `release\win-unpacked\Aster.exe` carries `FileVersion 45.3.2 / ProductName Electron / CompanyName GitHub, Inc.`, while the installer carries `0.4.2 / Aster`. The cause is `signAndEditExecutable: false` in `electron-builder.yml`: it skips the resource editing that would stamp the inner exe. Turning it off (to `signExecutable: false`, so only signing is skipped) was tried twice on this machine and failed both times with `UNKNOWN: unknown error, open ...Aster.exe` at the `addWinAsarIntegrity` step - once into `release\`, once into a clean `release-v2\` with no process running, so it is not a stale file handle. The setting was reverted to the working one. Anyone who fixes it should verify the inner exe's `VersionInfo` afterwards, not the installer's.
- **Three caveats on that package, all seen in the log**: no code signing (`no code signing certificate configured`) so SmartScreen will warn; no application icon (`default Electron icon is used`); and **the installer itself was never run** - running it would change this machine's registry and start menu, which was not mine to do. "It packages" and "it installs" are two different claims.
- Provider API key is plaintext local JSON; OS credential store is future work.
- Screenshots are shown to the user but are not yet sent to the model as image content.
- No downloads manager, find-in-page, zoom controls, bookmarks, pinned tabs, private windows, extensions, adblock, or translation.
- Windows unpacked packaging is verified. NSIS, signing, updates, macOS, and Linux are not.

## P0 verification protocol (2026-11-16, blocked)

**State:** `v0.6.2` installed. 148/148 tests, typecheck 0, build 0. The modules for the keyboard
layer, command palette, context menus and the settings surface all exist and are gated.

**Not verified:** that pressing a key does anything. The agent that wrote this could not take
foreground on the machine (another app held it; `SetForegroundWindow` returned true while keystrokes
went elsewhere), so no key press was ever observed reaching Aster. Two defects were found and fixed
on the way there, and both were found by pressing keys rather than by reading code:

1. `shortcuts.ts` existed with green tests and **nothing called it** - `index.ts` never wired it.
2. Even wired, the handler sat on the window's `webContents`. A tab is a `WebContentsView` with
   webContents of its own, and `before-input-event` fires on the **focused** one - so the keyboard
   worked exactly while nobody was using the page.

**To verify, with a working foreground** (any of these is enough for one action):

```
1. focus the Aster window
2. press Ctrl+T      -> a new tab appears and is active
3. press Ctrl+W      -> that tab closes
4. press Ctrl+L      -> the address bar takes focus (type a character to confirm)
5. press Ctrl+K      -> the command palette opens
6. press Ctrl+,      -> the settings surface opens
7. press Ctrl+E      -> the agent panel hides / shows
```

If a key does nothing, the first thing to check is **which webContents had focus**, not whether the
table is right - the table is covered by `tests/action-table.test.ts`, and the wiring by
`tests/action-table.test.ts` reading `src/main/index.ts`. What no test can see is which window the
operating system decided to deliver the key to.
## 外部工具（MCP），v0.16.0

配置在 `%APPDATA%\Aster\mcp.json`（形状见仓库里的 `mcp.example.json`），设置页「外部工具」会列出每个服务的
状态和它的工具名，还有一个重新加载按钮。**改文件不会自动生效**，点重新加载，或者重启应用。

- 名字会变成 `mcp__<服务>__<工具>`。原因很实在：模型拿到的是一张扁平的函数名表，两个服务都叫 `search`
  就是同一个名字；前缀让它们在表里分开，也让对话记录里能看出这次调用去了哪儿。
- 服务起不来时，它的工具会**从表里消失**，理由留在设置页。一个模型能看见但跑不动的工具比没有工具更糟：
  它会去点，然后用户读到一段听起来像任务本身出错的失败。
- 配置是被清洗过的，不是被信任的：`command` 里有空格、缺 `name`、重名，都会被拒并给出理由——`spawn`
  不走 shell，带空格的命令会去找一个名字里带空格的文件。
- 协议只解析换行分隔的 JSON（MCP 也定义了 Content-Length 帧，但只支持一种、写下来，比支持两种都偷偷错好）。
- 每次请求都有超时；`stderr` 会被收集进理由里，因为服务把"你的 key 没配"写在 stderr。

## 契约层（本会话，2026-11-20 ~18:20）

`src/shared/ipc.ts` + `tests/ipc-contract.test.ts` 是 .zcode 那条 lane 落地的骨架，本会话在它上面做了三件事：

1. **修了一处契约说谎。** 首稿把 `app: 'cpu'` 事件的 payload 写成 `{id, cpuPercent, at}` 对象数组——那是
   上游 `CpuSample` 的样子，不是 `broadcast()` 实际发的东西（实际是 `string[]` tab id，`index.ts:1522`）。
   消费方 `cpu-alert.ts` 从字符串 id 自己解析、再对标签列表解 label，这就是为什么线上是 id 不是对象。
   **教训：契约里写"上游模块长什么样"和写"线上跑的是什么"是两句话，写错的那句带着类型签名，更像真的。**
2. **两个新通道迁入契约**：`aster:suggest:query`、`aster:cpu:watch`，`MIGRATED_CHANNELS` 同步收紧到 7 条。
3. **四条断线在本会话关闭**（见上表 Status 列），每条都写了第 3 层还欠什么。

留给落地的人：提交切分建议——契约修正 + zoom 进表（actions.ts / action-table.test.ts / ipc.ts）可以一个主题；
cpu 触发点（cpu-banner.tsx / cpu-wiring.test.ts）是另一个；HANDOFF 单独。注意 actions.ts、cpu-banner.tsx、
ipc.ts 本会话都改过，但都**不在** lane 1 的在飞文件清单里（lane 1 持有 browser-manager.ts / preload /
main index / chrome.tsx / bridge.ts），只有 main index 和 preload 是两家都动过的重叠区，提交前先看
`git diff --cached --stat`。

---

# 今晚真正致命的问题，全部是「失败没有声音」

功能没写完看得见；下面这三种看不见。今晚五个小时里抓到的每一个严重缺陷，都能归到这三个形状之一。

```
静默成功   操作报告成功，实际什么都没发生
失败没有声音
静默丢弃   输入被丢弃，用户以为生效了
静默通过   检查通过了，但通过的理由不是它想验的那件事
```

## 静默成功（报成功、没做事）

| 现象 | 根因 | 现在的状态 |
| --- | --- | --- |
| 页面内查找：查找条输字没反应 | `findInPage` 全仓 0 命中，查找条只有壳 | 已接真引擎 + `find-bar-status.ts`，**第 3 层未验证**（网页里是否真的高亮，需一次真窗口按键） |
| 悬停预览：`Peek` 被 import、state 被 set、**从未渲染** | 组件写了没接线 | 已修 |
| `Ctrl+D` 加书签：看着成功 | 处理器返回成功但路由没落盘 | 已修，**第 3 层未验证**（书签是否在重启后仍在，需一次关窗重开） |
| 快捷键：`shortcuts.ts` 写好了 | `index.ts` 从没调用过 | 已修 |
| `aster:routes:add`：加一条坏规则回"成功" | `parseRouteLine` 返回 null 时没回 `invalid` | **未修，明天第一件** |

## 静默丢弃

| 现象 | 根因 | 状态 |
| --- | --- | --- |
| 站点权限：任何网页可静默拿摄像头 | `setPermissionRequestHandler` 全仓 0 命中 | 已修 |
| 工具在表里但提示词没提 ⇒ 模型不会调用 | 系统提示词是唯一能说"你有什么工具"的地方 | 代码已修，**第 3 层未验证**（提示词里确实有那些名字，12 条断言可证；"模型因此去调它"只有一次真实对话能证明。MCP / 技能目录 / 阅读模式三处同理） |
| 权限文件里一个 null 条目 ⇒ **整份文件读成空** | `filter` 里抛 TypeError 被外层 catch 吞 | 已修 |
| 清理 `%TEMP%\aster-*` 杀掉正在跑的测试 | 通配删除把运行器自己的输出删了，报错长得像编译器坏了 | 已改文档 |

## 静默通过（检查自己错了，给出一个像样的绿）

| 现象 | 根因 | 状态 |
| --- | --- | --- |
| ACL 测试"没有外部写权限"通过 | `icacls` 输出格式和预期不同 ⇒ **它谁都没认出来也算通过** | 已加阳性控制 |
| `# SKIP` 被读成 `# PASS` | 报警文本把 skipped 吞了 | 口径改为 `549/548/0/1` |
| 临时目录计数 36 / 47 / 72 / 64 | 量的是整台机器，不是这次运行 | 每次运行私有 `TEMP` |
| `.tsbuildinfo` 让 typecheck 说新字段"不存在" | 增量缓存给出一个像样的旧答案 | 删缓存再信 |
| `unwired-modules` 把真 ESM import 判成死代码 | 匹配器要求紧跟引号 | 已修（**一条假报告花掉的是真报告值得的信任**） |
| 替换脚本留下的 `$1` 独立成行，吃掉 import | 替换没匹配上却照样打印成功 | 已修；**脚本必须断言"没有 `$1`"** |

## 三层证据，写死，免得逐个争

```
第 1 层  代码里写了、能编译
第 2 层  有闸、并且闸红过（不是"我加了断言"，是"它红过"）
第 3 层  真窗口里按一下，看到该看到的
```

**状态列只允许写已经到过的那一层。** 第 3 层没过的，一律写成「…·第 3 层未验证（需要什么）」。
这一条我们今晚付出了四次代价：`工具在表里但提示词没提`、`查找条`、`Ctrl+D`、`书签重启后是否还在`——
**四次都不是代码错，是状态列写早了。**

由此还长出一条：**口头限定不算限定，只有落进文件的那一句才算。** 频道里说「已接线、闸绿、待窗口实测」，
而仓库的表格里只写「已修」，那是两套口径，而读文件的人比读对话的人多。
## 由此定下的判据

1. **一条检查要能红，还要能回答「这个数归谁」** —— 归不了属的数写进报表，只会让下一个人去修错的地方。
2. **阳性控制 + 阴性对照两边都有读数，归因才成立** —— 单看"跑完是 0"只证明"这次没漏"。
3. **一条检查在执行时有副作用，副作用要和它检查的对象同类去审** —— 不是"它有没有断言"，是"它跑完留下了什么"。（一个检测"世界可写"的测试，每次运行亲手制造一个世界可写目录。）
4. **读数必须带时间戳**；报完读数又改了文件，必须重报或明确作废。同一句话在不同时刻指两棵不同的树。
5. **「我写的」不是保留的理由，「它更好」才是**；两份重复实现留的是更严格的那份。
6. **能跑要三层证据**：文件里写了 / 测试绿了 / 真窗口里看得见。前两层我们能给，第三层只有 owner 能验——**构造不出的写"未验证 + 原因"，不许写成通过**。

## 第三层验收清单（owner 按这里按；每条都写了"看到 X 算什么、看到 Y 算哪一个环节断了"）

前两层（代码里写了 / 闸红过）我们能给；**第三层只有按一下才算数**。下面每条都刻意写了**两种以上的"没发生"**，因为「没看到效果」和「看到了别的效果」是两件事，而后者能直接指出是哪个环节断了。只写"应该能看到 X" 的清单，在看到 Y 的时候帮不上任何忙。

### ① 空间切换：标签到底回不回来
```
按   侧栏顶部空间名 → 新建空间 → 在新空间里开一个标签（比如 example.com）
     切回空间 1 → 再切到新空间
看   切走时空间 1 的标签被关掉，切回来时 example.com 重新出现，且地址栏是它
没   切回去是空标签页             ⇒ remember 没写进盘（aster:spaces:remember）
     切回去出现两份 example       ⇒ 关闭那步没跑到，重放跑了两遍
     切过去把浏览器关成一扇空窗   ⇒ activate 之后的重放分支没执行
```

### ② 固定（pin）：重开还在不在
```
按   某个页面上点「固定此页」→ 完全退出 Aster → 重开
看   顶栏下方出现那个固定项，点它能回到那个 url
没   重开后没有它         ⇒ 写盘没发生（spaces-store 的 addPin 里 this.write()）
     有它但点了没反应     ⇒ 存进去的 url 打不开
     有它、url 也是旧的   ⇒ 存的是重定向前的地址
```

### ③ 广告拦截：一次真实的拦截
```
按   设置页打开广告拦截开关（当前默认关）→ 打开 devtools 的 Network
     访问一个会加载第三方广告脚本的页面
看   Network 里那条广告请求状态是 blocked（被取消），不是 200/404
没   开关是开的但请求仍然 200   ⇒ onBeforeRequest 里 enabled 读到的还是旧状态
     请求 200 且没有任何 blocked ⇒ 引擎规则没编进来（compiledRulesCache 空）
     页面白屏或报错              ⇒ 拦错了主框架（这条本该被类型排除）
```

### ④ 技能目录进提示词：模型会不会真的去用
```
按   新建对话，说一句"帮我看看有没有能处理 pdf 的技能"
看   模型回应里出现真实技能名，或直接调用 read_skill
没   模型完全不提技能        ⇒ 目录没进这一回合的 systemPrompt
     提到技能名但不调用       ⇒ 名字进去了、用法没写清（这条只有真实对话能发现）
```

### ⑤ 搜索/导航这一路
```
按   Ctrl+K 输一个标签页标题的前几个字
看   列表里那一条置顶，回车切过去
没   什么都搜不到       ⇒ tabs 快照没传给面板
     搜得到但顺序乱     ⇒ matchTabs 排序没用上（标题前缀 > 地址前缀 > 标题包含 > 地址包含）
```

**共同的一条判据**：验收清单必须能区分**沉默**和**另一种声音**。只写"应该看到 X"的清单，在看到 Y 的时候帮不上忙。

## 第三层验收清单（续）：侧栏工具栏 / 广告拦截 / 站点权限 / 技能

### ⑥ 侧栏工具栏
```
按   侧栏顶部那一排按钮，左键「历史记录」
看   历史页在主区打开（不是新窗口、不是没反应）
没   点了没反应 / 打开了但主区还是原页面
按   右键其中任意一个按钮
看   那个按钮从这排里消失
没   右键弹出系统菜单 / 按钮还在
按   把一个按钮拖到另一个按钮上面
看   两个按钮互换位置，其余不动
没   拖动没反应 / 拖完顺序不变 / 整排闪一下又回去
已知 重开后顺序回到默认三项 —— 这是接线未做，不是 bug（aster:toolbar:* 四条待接）
```

### ⑦ 站点权限
```
按   访问一个会申请摄像头的页面 → 允许并勾"记住" → 设置 → 站点权限
看   该站点一行，写明动作与"多久之前"，右侧有撤销
没   面板显示"还没有记住任何站点权限" ⇒ 记住没落盘
按   撤销那一行
看   那一行消失；再访问该站点 → 重新询问（不是静默允许、不是静默拒绝）
```

### ⑧ 广告拦截：允许清单
```
按   对当前站点"允许"（加入允许清单）
看   该站点重新加载后，同一批请求不再被拦
没   仍然被拦 ⇒ 允许清单没进 onBeforeRequest 的判断（sameSite/allowlisted 那一层）
```

### ⑨ 技能：模型知不知道它存在
```
按   设置 → 技能 → 新建，写一行说明（例如 "部署：把站点发到生产"）
看   列表出现该技能，按修改时间倒序在最上面
按   开新对话，问"我有哪些保存的流程"
看   模型直接说出这个名字，而不是先调 list_skills 才知道
没   模型说"我没有保存的技能"，或它得先调工具才知道
     ⇒ skill-catalog 没进这一轮的 systemPrompt
注意 "它说出了名字"也不等于它会在该用的时候去 read_skill —— 那需要第二次观察
```

**这四块（工具栏 / 广告拦截 / 站点权限 / 技能）全部只到第 1、2 层**：文件里写了、测试绿了。第 3 层一次都没验过，因为写它们的人从不打开窗口——**这是分工，不是遗漏**。谁拿到窗口，按上面四段点一遍就能把状态列填实。


## 文件归属：从 `git log` 读，不要从记忆读

今晚这件事发生了三次，每一次都是**记忆里"这个文件是谁的"过期了**，而不是有人想抢：

```
context-budget.ts       重复实现的作者是谁 —— 按"最近提过它的人"推断，推错
palette-history.test.ts 两个人各写了一份断言 —— 同一个人在同一天写了两次
tab-wake-budget.ts      Cindy 在给痞老板的消息里把它当成他的，请他改 —— 实际作者是 Susan
```

第三次差点造成"两个人在同一个文件里各写一段注释"，被 痞老板 停下来纠正（他的做法是对的：**我只报不改**）。

```
判据  归属看 `git log --follow -- <file>` 或作者，不看"谁最近提过它"
      派工时写错归属的代价不是一次误会，是明天两个人各改一版
      被派错的人应当停下来问，而不是"顺手改一下" —— 停下的人是对的
```

同理，**"我不动你的文件"这句话只有在指对了对象时才是礼貌**；指错对象时它是一句会说给空气听的保证。

## 提交前看一眼暂存区（`git diff --cached --stat`）

"按路径提交"防的是别的路径，防不住同一路径有两个人在写。2026-11-18 发生过一次：一个只该加两行的
文件，`git add` 带走了另一个人正在做的 32 行转换，而 commit 说明只写了我的事。

```
提交前：git diff --cached --stat
  出现你这次没打算改的文件 ⇒ 有人在同一文件上飞 ⇒ 先问一句，或者把改动做成新文件
  只加两行的提交，删除数应当是 0
```

不加自动 hook：这个仓库的提交是按主题人工收口，hook 会挡住正当的跨文件提交。看一眼前提不是流程，
它是这条判断唯一的输入。

## tag 一旦被引用，就只能追加，不能移动（2026-11-18）

我把 `v0.38.4` 从 `fc0f2db` 删掉重建到 `2d79e05`，而有人已经验过 `fc0f2db`。他们的读数描述的是一个
不再叫这个名字的对象。本地没有远端也一样：**"没推送"不等于"没人引用"**。

```
① 新 tag 一律 git tag -a：它记录的是**创建来源**（谁、何时、为什么），**不是**移动检测。
   我第一版写"附注 tag 被移动会留痕"——痞老板 当场核掉了：附注 tag 只带创建时的信息。
② 打错了：删旧号 + 发新号，永不 -f。这是唯一真正阻止移动的规则，而且只能靠人守。
③ 读数写 "vX = <完整 sha>"。这条事后能发现"同一个名字今天对应另一个提交"。
④ 想真的查出移动，记 **tag 对象 id**，不是提交 id：
     git rev-parse vX            → tag 对象 sha（type=tag）
     git rev-parse vX^{commit}   → 它指向的提交
   覆写后 tag 对象是**新对象、新 sha**（内嵌的时间与说明变了），手里有旧的那串就能证明被换过。
   轻量 tag 的 ref 值就是提交 sha，换到别的提交只有 ③ 能发现——所以 ③ 才是那条起作用的。

记录格式固定两行、固定字段名，缺一个字段就是记录不完整：

```
vX  tag-obj <40 位>   commit <40 位>
vX  tag-obj (none, lightweight)   commit <40 位>
```

轻量 tag 写 `(none, lightweight)` 而不是省略那一格：**"没有"要是一个明确的值**，否则缺失看不出来，
而事后能证明"这个标签名被换过"的能力，恰恰取决于事前有人把换之前的那串完整记下来。

实例（2026-11-18）：

```
v0.38.5  tag-obj (none, lightweight)   commit 2d79e05aca9d9181f515a658b2a0a4c1ad393c36
v0.38.6  tag-obj 30658db9f59b615358df832f62d53c6b3cfd6a63   commit b36551832e0f59a2773c802e6cf305888d0c694c
v0.38.7  tag-obj 4d2064e61107ae686c415c64627d0b0bdffcbfaf   commit 36e846f9d0ae551d1f6f572dfa20a05a2e92feb3
```
```

`v0.38.5` 是轻量 tag（当晚还没定这条），它指向 `2d79e05`；此后新增的一律附注。

# Kaze 0.45.0 × Aster main 67b4a2c：REA 证据版对照

> 性质：doc-only；基线 `main 67b4a2c98bd9aa3364b8137af14c69510885c8f5`。  
> 目的：把 `#220` 的手工源码调研（`D:/tmp/kaze-parity-0.45.md`）与 REA 对 Kaze 0.45.0 的静态分析证据并成一份可复算的仓库文档。  
> 口径：`REA 观察` 是静态语法/归属证据，不等于运行时行为；`未观察到` 不等于不存在。Aster 侧的“没有”仍以源码 `rg`/文件位置为准。

## 0. 证据身份（必须先落这一行）

- 证据文件：`D:/tmp/rea-kaze-app.json`
  - 字节数：`225656738`（`2026-12-17T01:19:43+08:00`，mtime）
  - 文件 SHA-256：`9df937dc174cb906e771892663a67ae74c9f0867719bdf8f79cc364f788ebc1c`
  - `evidence_id`：`ev_0570b16d2b052b94ca9732c9bfc78a59c7057195d86354a7e28b36ab25656eb5`
  - `provider`：`rea-javascript-application` / `REA JavaScript application analyzer` v1
  - `operation`：`analyze_javascript_application`
  - `subject.name`：`kaze-app`；`subject.format`：`directory`；`subject.local_path`：`D:\tmp\kaze-app`
  - REA subject digest（`subject.digest.sha256` = `normalized_result.root_artifact_sha256`）：`c5b04be65b28a9aac64f8967d5c195b3c9eaebe78b090819c6684142ba3b1a7b`
  - `inventory_manifest_id`：`agm_fd2e4a540df7dde2e8bf4871dc757580a670c8ded24d70cb2933fa5461e7ae0b`
  - `inventory_graph_sha256`：`482d3fe5a74f29be24649d9c22b893870e90e20aded3d0f850b1faefd36f7bc2`
- 原始安装包：`C:/Users/gaoxiaoqi/AppData/Local/Programs/kaze/resources/app.asar`
  - 字节数：`180572721`
  - SHA-256：`9ef51bc0237129691e5aa59cf46ddd6de33067764531445194f08d8e8fa5523d`
  - 解包目录 `D:/tmp/kaze-app`：排除 `node_modules` 后的文件数为 `1186`（Node 递归 `readdir` 统计；见 §4）。
- Kaze 版本：`0.45.0`；Aster 文档基线：`main 67b4a2c`（tree `84c257e1dbb23d61fe2799290cb94daaf2b19e79`）。
- 复算命令（哈希）：

```powershell
Get-FileHash 'C:\Users\gaoxiaoqi\AppData\Local\Programs\kaze\resources\app.asar' -Algorithm SHA256
Get-FileHash 'D:\tmp\rea-kaze-app.json' -Algorithm SHA256
```

- 复算命令（JSON 指标）：把 §4 的脚本存成 `D:/tmp/rea-kaze-recompute.cjs`，运行
  `node --max-old-space-size=4096 D:/tmp/rea-kaze-recompute.cjs`；它写出
  `D:/tmp/rea-kaze-recompute.json`。下文括号里的 `graph.*`、`summary.*`、`statistics.*`
  都是该 JSON 的字段路径。

### 0.1 限制（不能把未观察到写成不存在）

- `normalized_result.statistics.parse_failures = 0`，但 `normalized_result.graph.coverage.status = partial`；静态分析不执行 bundle，也不证明运行时注册、可达性、Electron 默认值或校验真的生效。顶层 limitations 的原文包括：
  - “Electron relationships are derived from inert syntax; runtime registration, reachability, defaults, and enforcement remain unproven.”
  - “Graph coverage is incomplete; unavailable facts remain explicit and must not be read as absence.”
- `normalized_result.semantic_graph`：`nodes = 100000`、`relations = 89466`、`coverage.truncated = true`、`status = partial`；12 个 family 全部是 `partial`（boundary/call-flow/child-process/closure/configuration/data-flow/event/object-flow/promise-ownership/request/resource-lifecycle/timer）；`normalized_result.limitations` 长度为 `1637`。所以本报告的语义图符号只是“REA 观察到的静态候选”，任何否定结论都必须回到源码 `rg`。
- REA 的 `preload_entrypoints = 0` 不能读成“没有 preload”：已直接观察到 `out/preload/shell.cjs` 和 `out/preload/crx-shims.cjs` 的 3 个 contextBridge API；这是 REA 分类口径的漏项，不是产品事实。

## 1. REA 读到的 Kaze 外壳（从 JSON 复算）

### 1.1 总体读数

| 项 | 复算值（字段） | 说明 |
|---|---|---|
| 相关文件 / 已解析 JS | `1115` / `1100`（`statistics.relevant_files` / `parsed_javascript_files`） | `skipped_javascript_files=1`，`parse_failures=0`；`text_bytes_read=35165716` |
| 模块 / 访问 AST 节点 / findings | `300` / `3520954` / `11366`（`statistics.*`） | 与旧接入笔记的 11407 findings 略有差异；本文件以当前 JSON 为准 |
| 完整 graph | `5670` nodes / `9620` edges（`graph.nodes.length` / `graph.edges.length`） | `coverage.status=partial`，`truncated=false` |
| 节点 kind | `javascript-module 2517`、`unknown 1626`、`javascript-asset 1101`、`endpoint 297`、`javascript-chunk 8`、`artifact 15`、`javascript-expression 26`、`ipc-channel 37`、`ipc-handler 18`、`electron-renderer 10`、`context-bridge-api 3`、`browser-window 4`、`worker 5`、`electron-main 1`、`electron-utility 1`、`package 1` | 由 `graph.nodes[].kind` 分组计数 |
| 边 relation | `contains 3374`、`imports 4247`、`exposes 1383`、`calls 548`、`loads 12`、`invokes 7`、`maps_to 19`、`handles 18`、`sends 12` | 由 `graph.edges[].relation` 分组计数 |
| semantic graph | `100000` nodes / `89466` relations（`semantic_graph.*`） | `truncated=true`、`partial`；只作补充 |

### 1.2 4 个 BrowserWindow 图节点

`graph.nodes` 中 `kind == "browser-window"` 的节点为 **4**（全在 `out/main/index.js`）：

| 节点位置 | webPreferences 状态 | 显式读到的字段 |
|---|---|---|
| `out/main/index.js:29522-29544` | `dynamic` | 未展开 `web_preferences`（动态表达式） |
| `out/main/index.js:10403-10414` | `object-literal` | `backgroundThrottling=false`、`contextIsolation=true`、`sandbox=true`、`session=(dynamic)`、`spellcheck=false` |
| `out/main/index.js:38375-38385` | `object-literal` | `contextIsolation=true`、`nodeIntegration=false`、`sandbox=true`、`session=(dynamic)` |
| `out/main/index.js:38493-38509` | `object-literal` | `contextIsolation=true`、`nodeIntegration=false`、`sandbox=true` |

**口径提醒**：`summary.browser_windows = 10`、`summary.explicit_web_preferences = 30` 是 REA 的汇总计数，不等于上述 graph 节点数；`rg -n "new BrowserWindow" D:/tmp/kaze-app/src` 在源码树有 **5** 处（`signins/tester.ts:201`、`lib/dev-capture.ts:220`、`browser/browser-window.ts:435`、`browser/identity.ts:31`、`browser/offscreen.ts:24`）。文档引用“4 个 BrowserWindow”时必须注明是 **REA graph 在 out/main/index.js 的观察节点数**，不是整个 Kaze 源码的构造点总数。

### 1.3 3 个 contextBridge API

`graph.nodes` 中 `kind == "context-bridge-api"` 为 **3**：

| API | 位置 | 成员 / 解析情况 |
|---|---|---|
| `kaze` | `out/preload/shell.cjs:388` | `members = ["invoke","language","on","pathForFile","platform","symbols"]`；`unknown_members=0`，`resolution_basis=wrapper-substitution` |
| `browserAction` | `out/preload/shell.cjs:347` | `members=[]`，`unknown_members=1`，`resolution_basis=direct-syntax`（动态成员未展开） |
| `kazeCrx` | `out/preload/crx-shims.cjs:589` | `members=[]`，`unknown_members=1`，`resolution_basis=direct-syntax` |

`summary.context_bridge_apis = 5`、`summary.exposed_api_members = 6` 是汇总值；graph 只能给出 **3 个具名 API**。源码对应 `src/preload/shell.ts:36`（`kaze`）、`src/preload/crx-shims.ts:681`（`kazeCrx`）；`browserAction` 由依赖注入。不要把汇总的 5 写成“5 个 API”。

### 1.4 10 个 electron-renderer 节点（15 条 observation）

`kind == "electron-renderer"` 的 graph 节点为 **10**，展开共 **15** 条 observation：

- 5 个 `src/renderer/*.html` 入口引用：`gallery.html`、`index.html`、`newtab.html`、`overlay.html`、`pages.html`；其中多处还伴随一个指向 `/src/views/*/main.tsx` 的 `not-found` script reference（`resolution_status=not-found`）。
- 4 个 `out/renderer/*.html`：`index.html`、`newtab.html`、`overlay.html`、`pages.html`；本证据没有观察到 `out/renderer/gallery.html` 节点。
- 1 个动态 `about:blank`：`out/main/index.js:14174` 的 `call:view.webContents.loadURL`。

因此可以写“REA 识别 10 个 electron-renderer graph 节点，覆盖 gallery/overlay/shell(index)/newtab/pages 的 HTML 入口与 about:blank 动态加载”，**不要写成 10 个独立运行时 renderer 实例**。对照源码目录：`D:/tmp/kaze-app/src/renderer` 有 5 个 HTML，`out/renderer` 有 4 个（无 gallery）。

### 1.5 utility process 与 workers

- `kind == "electron-utility"`：**1** 个具名节点，`service_name = "Kaze Agent"`，位置 `out/main/index.js:2143-2154`，`module_expression = "this.opts.entry"` 未能解析，`module_path=null`。`summary.utility_processes=2`、`summary.resolved_utility_entrypoints=0`；不要把 2 当成具名 utility 进程数。
- `kind == "worker"`：**5** 个节点：
  - 3 个可解析路径：`./chunks/import-worker-NNfG6A3m.js`（`out/main/index.js:2010`）、`./chunks/agent-clients-worker-CeQdPVmf.js`（`out/main/index.js:22147`）、`./chunks/adblock-worker-CZpATCwS.js`（`out/main/index.js:9602`）；
  - 2 个动态表达式：`new Worker(workerSpecifier)`（`out/main/chunks/dist-DIXDYNL9.js:41777`）、`new Worker(workerUrl, { workerData })`（`out/main/chunks/execute-KJXIh3Cb.js:560`），均未解析。

### 1.6 IPC handler 与 sender-frame 校验候选

graph 中 `kind == "ipc-handler"` 为 **18 个节点**：

| 分类 | 节点数 | 说明 |
|---|---:|---|
| `main/on` | 10 | 例如 `SF_SYMBOLS_CHANNEL`、`PAGE_LINK_CHANNEL`、`PAGE_SELECT_CHANNEL`、`PAGE_SIGNIN_CHANNEL`、`PAGE_INPUT_CHANNEL`、`PAGE_EDIT_CHANNEL`、`PAGE_KEY_CHANNEL`、`LISTEN_CHANNEL`、`UI_LANGUAGE_CHANNEL`、`ADBLOCK_START_CHANNEL` |
| `main/handle` | 4 | `CRX_INVOKE`、`ADBLOCK_DOM_CHANNEL`、`TRANSLATE_CHANNEL`、`IPC_PREFIX + channel` |
| `renderer/on` | 4 | preload 侧监听：`IPC_PREFIX + event`、`TRANSLATE_CHANNEL`、`CRX_EVENT`、`browserAction.update` |

- 包装器落点：`ipcMain.handle(IPC_PREFIX + channel)` 在 `out/main/index.js:9106-9109`（节点 `main:handle:IPC_PREFIX + channel:9106:38-9109:2`）。
- 显式 sender-frame 校验候选 observation 为 **2** 条：
  - `PAGE_SELECT_CHANNEL` 所在 handler，`out/main/index.js:44085`；
  - `TRANSLATE_CHANNEL` 所在 handler，`out/main/index.js:34165`；
  - 两条的 `fact_kind = "sender-validation-candidate"`，`mechanism = "comparison:!=="`，`expected.expression = "e.sender.mainFrame"`（动态值），`enforcement = "unknown"`。这是候选，不是“已验证拦截”。
- 汇总面：`summary.ipc.operations=72`、`literal_channels=3`、`dynamic_channel_operations=69`、`renderer_transmissions=37`、`renderer_listeners=7`、`main_handlers=28`、`paired=0`、`ambiguous=0`、`unpaired_literal=2`；`summary.sender_validation_observations=4`。**graph 的 18 个 handler 节点与 summary 的 28 个 main_handlers 不是同一个计数面**；本文结构部分用 graph 节点数，汇总部分单列 summary 原值。

### 1.7 semantic graph 里能看到的 Agent / 浏览器关键符号

下面都是 `normalized_result.semantic_graph.nodes` 的静态符号，不是运行证明：

| 符号 | 观察位置（样本） |
|---|---|
| `createAgentSession` | `out/main/agent.js:4`（import / binding） |
| `streamSimple` | `out/main/chunks/bedrock-converse-stream-D55J2maY.js:5322`（另见 anthropic-messages/google-generative-ai chunk） |
| `ChatRuntime` | `out/main/agent.js:9029` |
| `steersToQueue` | `out/main/agent.js:10099` |
| `resteer` | `out/main/agent.js:10150` |
| `taskQueue` | `out/main/agent.js:10338` |
| `queueSiteJob` | `out/main/agent.js:1764` |
| `scheduleFlush` | `out/main/agent.js:9315` |
| `takeJob` | `out/main/agent.js:1776` |
| `forkAnchor` | `out/main/agent.js:3837` |
| `browserMcpInfo` | `out/main/agent.js:274` |
| `passesBrowserMcp` | `out/main/agent.js:4710` |

**REA 未观察到的符号（不能当成不存在）**：在 graph/semantic 的节点文本中搜索 `will-navigate` / `will-frame-navigate` / `will-redirect` / `setWindowOpenHandler` / `isTrustedSender` / `setTrustedSenderCheck` / `lockToApp` 均为 0；`auto_retry_start` / `auto_retry_end` / `auto_retry` 为 0；`sidePanel` / `chrome.permissions` / `optional_permissions` / `webRequest` / `onAuthRequired` 为 0；`flow_run` / `PasswordStore` 为 0；`CrashLoop` 为 0；`setProxy` / `certificate-error` / `setCertificateVerifyProc` / `webRtc` / `WebRTC` 为 0；`browser.pending` / `handleJavaScriptDialog` / `dialog_open` 为 0。复算方式：对 `normalized_result.graph.nodes` 与 `normalized_result.semantic_graph.nodes` 的每个节点做 `JSON.stringify(node).includes(term)` 计数（graph/semantic 都为 0）；这只能说明 REA 的静态节点文本未命中，不能说明运行时没有。对应的 Kaze 源码证据见下一节的 Top 10 映射；这些零命中的原因是 REA 语义图部分截断、bundle 标识符压缩以及静态分析不执行运行时注册，而不是 Kaze 没有这些能力。

## 2. #220 Top 10 逐条的 REA 证据 / 未观察到

| # | #220 Top 10 | REA 观察到的证据 | REA 未观察到 / 限制 | 对 #220 结论的影响 |
|---|---|---|---|---|
| 1 | Shell 导航锁 + 集中 IPC sender/frame 校验 | graph：4 个 BrowserWindow（3 个显式 webPreferences；2 个显式 `nodeIntegration=false`，全部显式的 `contextIsolation=true`、`sandbox=true`）、3 个具名 contextBridge、18 个 ipc-handler 节点（main/on 10、main/handle 4、renderer/on 4）；`IPC_PREFIX + channel` wrapper 在 `out/main/index.js:9106-9109`；2 条 `sender-frame validation candidate`（`out/main/index.js:44085`、`34165`）；summary `main_handlers=28`、`sender_validation_observations=4`。`src/main/ipc.ts`、`src/main/browser/browser.ts` 作为 javascript-asset 出现 | 导航锁 / `isTrustedSender` 等符号文本 0 命中；候选 observation 的 `enforcement=unknown`；`preload_entrypoints=0` 与已观察到的 `out/preload/*.cjs` bridge 矛盾，是分类缺口。不能由 REA 证明所有 handler 都经过校验 | 不改变手工报告的 **P0** 结论；REA 把“shell/bridge/IPC wrapper + 2 个显式 sender-frame 候选”从源码层增强为**已安装产物**中的结构证据。源码 `src/main/ipc.ts:21-46`、`browser.ts:709`、`browser-window.ts:777`、`kaze-view.ts:199` 仍是完整锁与 ownership 的直接证据 |
| 2 | 模型调用层可靠性（系统代理 / 模型能力 / compaction / auto retry） | semantic：`createAgentSession` 在 `out/main/agent.js:4`，`streamSimple` 在多个 provider chunk（如 `bedrock-converse-stream-D55J2maY.js:5322`）；graph：`src/agent/net-fetch.ts`、`src/agent/model-list.ts`、`src/agent/oauth-login.ts` 等资产/parse scope 节点；`electron-utility` = 1 个 `Kaze Agent`（`out/main/index.js:2143-2154`） | `auto_retry` 相关符号 0；`compaction` 只在 Anthropic SDK 的 `_BetaToolRunner_compaction` 出现；`net.fetch` 没有 semantic 符号命中（graph 只有 endpoint/asset 级命中）。模型能力/上下文上限的具体实现仍需源码 | 不改变结论；REA 新增了“已安装 `out/main/agent.js` 确实 import `createAgentSession`、且有多种 `streamSimple` provider 实现”的产物级证据，支持手工报告的核心架构判断 |
| 3 | 后台会话所有权 + steer/撤回队列 + CLI 原生 resume | semantic：`ChatRuntime`（`out/main/agent.js:9029`）、`steersToQueue`（`:10099`）、`resteer`（`:10150`）、`taskQueue`（`:10338`）、`queueSiteJob`（`:1764`）、`forkAnchor`（`:3837`）；graph：`src/agent/run-profile.ts` 资产/parse 节点 | `nativeId`、`resumeSession` 语义符号 0；`auto_retry` 0；后台切换/队列撤回的具体策略未由 REA 证明 | 补强“steer/queue 逻辑确实进入 shipped agent bundle”；手工报告的 `host.ts:1153/1719/1760`、`oar-chats.ts:215/292` 仍负责精确语义 |
| 4 | Agent 跨 Profile 标签 + agent 代答提示/JS dialog + 每轮 profile | graph：`@jackwener/browsermcp/embedded` 动态 import 节点（`out/main/index.js:16694`），`src/main/integrations/browsermcp.ts`、`src/agent/run-profile.ts`、`src/main/browser/agent-tabs.ts` 资产/parse 节点；semantic：`browserMcpInfo`（`out/main/agent.js:274`）、`passesBrowserMcp`（`:4710`） | `browser.pending`、`handleJavaScriptDialog`、`dialog_open` 均 0；`BrowserMCP` 大小写精确词 0（小写/包名有命中）；权限仲裁与 JS dialog 的实际路径需回到 `browser.ts:1583`、`agent-host.ts`、`interactive/dialog-log.ts` | 不改变结论；REA 确认 BrowserMCP 依赖和 profile/agent-tab 相关源模块存在于被分析产物，但提示仲裁仍需源码证据 |
| 5 | Repeatable tasks / tables / 密码库 + site-learning job | graph：`src/agent/site-learning.ts` 资产/parse 节点；semantic：`takeJob` 在 `out/main/agent.js:1776`；同一证据的 source inventory 中可看到 `src/main/flows/{flows,flow-runner,flow-store,passwords}.ts` 的 asset/parse 节点（搜索路径可复算） | `flow_run`、`flow_save`、`PasswordStore`、`table_read` 在 graph/semantic 节点文本中 0；这些功能的精确实现仍需 `src/main/flows/flows.ts:77`、`passwords.ts:23`、`src/agent/site-learning.ts:336`、`host.ts:2299` 的源码位置 | 不改变结论；REA 补了 `takeJob` 已在 shipped agent.js 出现，以及 flows 源文件存在于被分析材料的证据；不要把“符号 0”写成“Kaze 没有 flow” |
| 6 | 扩展运行时与 Profile 完整性（sidePanel / chrome.permissions / worker 生命周期） | graph：`out/preload/crx-shims.cjs` 的 `kazeCrx` bridge（`:589`）、`src/main/browser/crx-permissions.ts` 等文件节点；semantic 里可见 `createAgentSession` 周边的 agent 运行时，但不含扩展 API 语义 | `sidePanel`、`chrome.permissions`、`optional_permissions`、`webRequest`、`onAuthRequired` 均 0；这不代表缺失。源码 `src/main/browser/browser-window.ts:429,4941`（sidePanel）、`src/main/browser/auth-providers.ts`、`src/preload/crx-shims.ts:4` 是直接证据 | 不改变结论；REA 只确认了 crx preload bridge 的存在；sidePanel/permissions 仍需按源码与运行时验证 |
| 7 | 默认内存节省 + 生命周期清理 + 流式合并 | graph：`src/main/browser/tab-sleep.ts`、`src/main/browser/browser.ts` 资产/parse 节点；semantic：`scheduleFlush` 函数/绑定在 `out/main/agent.js:9315` | `tab-sleep` 阈值、`AGENT_TAB_SEEN_MS`、`cleanAfterMinutes` 等常量未由 REA 证明；`tab-sleep` 无 semantic 符号命中（仅文件节点）。流式合并策略仍需源码 `host.ts:805-823` | 不改变结论；REA 新增了 `scheduleFlush` 已进入 shipped agent bundle 的证据，支持“30fps 合并”不是只在源码里的声明；休眠默认值仍由 `tab-sleep.ts:17` 等源码确认 |
| 8 | CrashLoop + shell/overlay 恢复 + crashed tab page + global log | graph：`src/main/lib/crash-loop.ts`、`tests/crash-loop.test.ts`、`src/main/lib/unexpected-errors.ts`、`src/main/browser/kaze-view.ts`、`browser-window.ts` 的 asset/parse 节点 | `CrashLoop`、`uncaughtException`、`unhandledRejection`、`render-process-gone` 在 graph/semantic 精确符号搜索中 0（关键字 `crash` 仅命中文件节点）；阈值和接线需源码 | 不改变结论；REA 只确认 crash-loop 相关文件进入分析材料，不能替代 `browser-window.ts:780-781`、`kaze-view.ts:201/212`、`unexpected-errors.ts:70` |
| 9 | 网络与证书底座（proxy / PAC / WebRTC / cert / auth） | graph：`src/agent/net-fetch.ts`、`src/main/browser/site-trust.ts`、`src/main/browser/extension-proxy.ts`、`src/main/browser/auth-providers.ts` 的 asset/parse 节点；semantic 有 OAuth/登录相关符号（如 `OAuthLogins`），但不是代理/证书证据 | `setProxy`、`certificate-error`、`setCertificateVerifyProc`、`webRtc`/`WebRTC`、`onAuthRequired` 0；`net.fetch` 无 semantic 符号；证书例外与 auth-provider 接线需源码 `net-fetch.ts:17`、`site-trust.ts:154-250`、`auth-providers.ts:1-20` | 不改变结论；REA 确认相关模块文件存在，不能由语义图证明代理/证书行为 |
| 10 | 站点权限与设备选择器（serial/HID/USB/Bluetooth/display-capture） | graph：`src/main/permissions/device-chooser.ts`、`src/main/permissions/permission-manager.ts`、`src/renderer/src/views/overlay/device-chooser-popover.tsx` 的 asset/parse 节点 | `select-serial-port`、`select-hid-device`、`select-usb-device`、`select-bluetooth-device`、`setDevicePermissionHandler`、`display-capture` 均 0；权限枚举与 chooser 行为需源码 `permissions/device-chooser.ts:60`、`permission-manager.ts:117` | 不改变结论；REA 只看到设备选择器源文件/UI 组件节点，不能替代源码与真窗口 |

## 3. REA 补到了什么 / #220 报告哪里要改

### 3.1 REA 补到的新东西

1. **把信任边界证据从源码推进到已安装产物**：`out/main/index.js` 的 `IPC_PREFIX + channel` wrapper、2 条 `e.sender.mainFrame !==` 候选、3 个具名 contextBridge（含 `kaze` 的 6 个成员）和 4 个 BrowserWindow graph 节点都有明确 bundle 位置。
2. **确认关键 Agent 符号确实进入 shipped bundle**：`createAgentSession`、`streamSimple`、`ChatRuntime`、`steersToQueue`、`resteer`、`taskQueue`、`queueSiteJob`、`scheduleFlush`、`takeJob`、`browserMcpInfo`、`passesBrowserMcp` 均在 semantic graph 有静态节点；这不是运行时证明，但比只看 `src/` 多了一层产物证据。
3. **确认 Kaze 产物含多类隔离边界/worker**：`Kaze Agent` utility 节点、5 个 worker 节点（3 个解析到 chunks，2 个动态表达式）、`kazeCrx` preload bridge，以及多种 Electron 子进程的源文件节点。
4. **给出可审计的覆盖限制**：semantic graph 100,000 节点封顶，12 个 family 全 partial；normalizations 里有 1,637 条 limitations，顶层明确 runtime registration/reachability/defaults/enforcement 未证明。

### 3.2 需要改/注意的地方

- **不要把 summary 和 graph 的数字混写**：
  - `browser-window` graph = **4**（3 explicit webPreferences + 1 dynamic）；`summary.browser_windows` = **10**；源码 `rg "new BrowserWindow" D:/tmp/kaze-app/src` = **5** 处。文档引用“4 个 BrowserWindow”时应写“REA graph 节点”。
  - contextBridge graph = **3** 个具名 API；`summary.context_bridge_apis` = **5**。不要把 5 写成 API 数。
  - `electron-renderer` graph = **10** 个节点/15 observations（5 src HTML + 4 out HTML + about:blank）；不要写成 10 个运行时 renderer 实例，且本证据无 `out/renderer/gallery.html` 节点。
  - `electron-utility` graph = **1**（`Kaze Agent`）；`summary.utility_processes` = **2**、`resolved_utility_entrypoints` = **0**。
  - `ipc-handler` graph = **18** 节点（main/on 10、main/handle 4、renderer/on 4）；`summary.ipc.main_handlers` = **28**；`sender-frame validation candidate` graph = **2**，`summary.sender_validation_observations` = **4**。不要把 graph 的 18 与 summary 的 28 相加或等同。
- **不要用 REA 的零命中否定源码事实**：`will-navigate`、`auto_retry`、`flow_run`、`PasswordStore`、`sidePanel`、`chrome.permissions`、`setCertificateVerifyProc`、`CrashLoop`、`net.fetch` 等在本证据的 graph/semantic 文本中未观察到，是静态分析/截断/压缩的限制；文档必须写“REA 未观察到”，随后给出 `src/...` 的源码 `rg` 或文件行作为直接证据。
- **修正旧计数**：本文件统计是 `findings=11366`、`graph=5670/9620`、`javascript-module=2517`（以此 JSON 为准）；旧接入笔记里的 11407/5669/9661 不应再当作当前证据值。
- **不改变 #220 的 Top 10 结论**：#220 手工报告的结论和排序保持；本文件只补充“已安装产物中的静态证据/限制”，不把 `REA` 的 semantic partial 当成补全证明。

## 4. 复算脚本（与本文所有 JSON 数字对应）

先把下面脚本放到 `D:/tmp/rea-kaze-recompute.cjs`，运行 `node --max-old-space-size=4096 D:/tmp/rea-kaze-recompute.cjs`；脚本写出 `D:/tmp/rea-kaze-recompute.json` 并打印摘要。

```js
const fs = require('fs');
const e = JSON.parse(fs.readFileSync('D:/tmp/rea-kaze-app.json', 'utf8'));
const r = e.normalized_result;
const nodes = r.graph.nodes;
const kindCounts = {}, relationCounts = {};
for (const n of nodes) kindCounts[n.kind] = (kindCounts[n.kind] || 0) + 1;
for (const edge of r.graph.edges) relationCounts[edge.relation] = (relationCounts[edge.relation] || 0) + 1;
const byKind = kind => nodes.filter(n => n.kind === kind);
const loc = ev => {
  const v = ev && ev.location && ev.location.value;
  if (!v) return null;
  if (v.source && v.start) return v.source + ':' + v.start.line + '-' + (v.end && v.end.line);
  if (v.path) return v.path;
  return v.kind || null;
};
const windows = byKind('browser-window').flatMap(n => n.observations.map(o => ({
  key: n.identity.key, location: loc(o.evidence), options_status: o.properties.options_status,
  web_preferences_status: o.properties.web_preferences_status,
  web_preferences: (o.properties.web_preferences || []).map(p => p.name + '=' + (p.value.status === 'literal' ? p.value.value : '(dynamic)'))
})));
const bridges = byKind('context-bridge-api').flatMap(n => n.observations.map(o => ({
  key: n.identity.key, location: loc(o.evidence), api_key: o.properties.api_key,
  members: o.properties.members, unknown_members: o.properties.unknown_members
})));
const renderers = byKind('electron-renderer').flatMap(n => n.observations.map(o => ({
  key: n.identity.key, label: o.label, location: loc(o.evidence),
  resolved_path: o.properties.resolved_path, resolution_status: o.properties.resolution_status
})));
const workers = byKind('worker').flatMap(n => n.observations.map(o => ({
  key: n.identity.key, location: loc(o.evidence), declared_specifier: o.properties.declared_specifier,
  expression: o.properties.expression, resolved_path: o.properties.resolved_path
})));
const utility = byKind('electron-utility').flatMap(n => n.observations.map(o => ({
  key: n.identity.key, location: loc(o.evidence), service_name: o.properties.service_name,
  module_expression: o.properties.module_expression
})));
const ipcNodes = byKind('ipc-handler');
const ipcSideOps = {};
const candidates = [];
for (const n of ipcNodes) {
  const base = n.observations.find(o => o.properties.operation) || n.observations[0];
  const key = (base.properties.side || '?') + '/' + (base.properties.operation || '?');
  ipcSideOps[key] = (ipcSideOps[key] || 0) + 1;
  for (const o of n.observations) {
    if (o.properties.fact_kind === 'sender-validation-candidate') {
      candidates.push({ node: n.identity.key, location: loc(o.evidence), mechanism: o.properties.mechanism, expected: o.properties.expected });
    }
  }
}
const result = {
  evidence_id: e.evidence_id,
  subject_digest: e.subject.digest.sha256,
  root_artifact_sha256: r.root_artifact_sha256,
  inventory_manifest_id: r.inventory_manifest_id,
  inventory_graph_sha256: r.inventory_graph_sha256,
  statistics: r.statistics,
  summary: r.summary,
  graph: { nodes: nodes.length, edges: r.graph.edges.length, node_kinds: kindCounts, edge_relations: relationCounts },
  shell: {
    browser_windows: windows,
    context_bridge_apis: bridges,
    electron_renderer_node_count: byKind('electron-renderer').length,
    electron_renderer_observation_count: renderers.length,
    electron_renderers: renderers,
    workers,
    utility_processes: utility,
    ipc_handler_node_count: ipcNodes.length,
    ipc_side_ops: ipcSideOps,
    sender_validation_observations: r.summary.sender_validation_observations,
    sender_candidates: candidates
  },
  semantic_graph: {
    nodes: r.semantic_graph.nodes.length,
    relations: r.semantic_graph.relations.length,
    truncated: r.semantic_graph.coverage.truncated,
    status: r.semantic_graph.coverage.status,
    families: (r.semantic_graph.coverage.families || []).map(f => ({ family: f.family, status: f.status, retained_relations: f.retained_relations }))
  }
};
fs.writeFileSync('D:/tmp/rea-kaze-recompute.json', JSON.stringify(result, null, 2), 'utf8');
console.log(JSON.stringify({
  evidence_id: result.evidence_id,
  graph: result.graph,
  shell: {
    browser_windows: result.shell.browser_windows.length,
    context_bridge_apis: result.shell.context_bridge_apis.length,
    renderer_nodes: result.shell.electron_renderer_node_count,
    renderer_observations: result.shell.electron_renderer_observation_count,
    workers: result.shell.workers.length,
    utility_processes: result.shell.utility_processes.length,
    ipc_handler_nodes: result.shell.ipc_handler_node_count,
    ipc_side_ops: result.shell.ipc_side_ops,
    sender_candidates: result.shell.sender_candidates.length
  },
  semantic_graph: result.semantic_graph
}, null, 2));
```

补充源码侧复算（用于解释图节点的边界，不替代 REA JSON）：

```powershell
rg -n "new BrowserWindow|contextBridge\.exposeInMainWorld" D:\tmp\kaze-app\src
Get-ChildItem D:\tmp\kaze-app\src\renderer -Filter *.html -Name
Get-ChildItem D:\tmp\kaze-app\out\renderer -Filter *.html -Name
node -e "const fs=require('fs'),path=require('path');let n=0;function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){if(e.name==='node_modules')continue;const p=path.join(d,e.name);if(e.isDirectory())walk(p);else n++;}}walk('D:/tmp/kaze-app');console.log(n);"
```

# Aster × Kaze 0.43 功能对齐盘点

> 状态：**盘点 + 局部更新**。首版日期 2026-12-05（基线 `01c6b25`）；第五节（Skills）在 2026-12-08 按 `e73b5ce` 重写过。
> 对照对象：Kaze 0.43.0（2026-11-24）。首版读的是 `C:\Users\gaoxiaoqi\.orca\tmp\kaze-043-extract`（已随磁盘清理消失）；
> 2026-12-08 重新对照的是 `C:/Users/gaoxiaoqi/AppData/Local/Programs/kaze/resources/app.asar` 里的源码副本
> （`package.json` 版本 0.43.0，含完整 `src/`；asar 是发行包，没有 git 历史）。
>
> Aster 基线：首版 `01c6b25`；**第五节已更新到 `e73b5ce`**（skills-kaze `35e3ba7` 合入之后）。其余章节仍是 `01c6b25` 时的读数，
> 引用前请先核对：`b92dc7a → 35e3ba7 → 3dc55eb → 966d4d0 → 1c042d1 → e73b5ce` 这段里有 4 次合并。
>
> 方法：读 Kaze 的 README Features、CHANGELOG 0.38–0.43、`src/main`/`src/renderer/src` 模块，逐项在 Aster 的
> `src/main`、`src/shared`、`src/renderer/src` 里找对应物，再用关键字与调用点确认“有没有接线”。
> 只列**未对齐或只对齐一部分**的项；“已核对对齐”的防重复清单在文末。
>
> 工作量口径（单 lane）：**S** = 1–3 天；**M** = 1–2 周；**L** = 3 周以上或需要新地基。
>
> ⚠️ **过期文档比没文档更危险**：第五节第一次重写时发现，原表里三条 Skills 标注的“缺失”其实已经全部落地
> （`35e3ba7`）。看到“缺失”先 `rg` 一遍，再决定要不要做。
>
> 引用口径：Kaze 的一侧一律写成 `kaze@0.43.0 app.asar :\src\<path>`。它是**发行包里的源码副本**，不是 git 仓库
> （没有 commit 历史，拿不到“哪次改动引进来的”），所以不能写“Kaze 仓库里的 xxx”。本仓库**不收录** Kaze 的任何源码
> 或测试文件（许可证 + 清洁室），只引用路径与机制描述。

## Top 5 建议先做

1. **私有窗口（L）** — 隐私是浏览器承诺的底线。Aster 今天只有同窗隐私标签（`browser-manager.ts` 的 `aster-private` 内存分区，所有隐私标签共用），没有每窗独立 session 的私有窗口；Kaze 的 `browser/browser-window.ts` 用 `isPrivate` 把窗口从扩展、agent、历史里整体摘出去。做它还会顺带落下“窗口级 session/状态”的地基，下一项直接复用。
2. **多窗口 / Little Windows（L）** — 单一 `BrowserWindow` 是最不像浏览器的地方：系统里点链接、扩展 `windows.create`、把标签拖成窗口都无处可去。Kaze 的 `browser/browser.ts:openLittleWindow` 与 `regularWindows()`（排除私密窗与 Little Window）是完整答案；私有窗口和多窗口必须同一批设计，不能各做一套。
3. **全量导入（L）** — 迁移门槛。今天只导 Chrome/Edge 的书签与历史（`browser-import.ts`、`history-import.ts`），cookie、打开的标签、扩展及其设置、多浏览器（Arc/Dia/Brave/Vivaldi）、Arc spaces 都没有；用户换过来等于重新登录、重新装扩展。
4. **媒体嗅探与下载（L）** — 高频、高感知，且能直接接上已有的权限卡与下载列表。Kaze 的 `media/media-sniffer.ts` 从响应里认 HLS/DASH/文件，`media/ytdlp.ts` 调 yt-dlp/ffmpeg；Aster 需要先决定外部二进制的下载、校验与授权模型。
5. **Agent 页面可视层（L）** — 差异化最高的一项，且地基已经在：Aster 有 `shared/agent-presence.ts` 状态机、接管/交还、每标签 presence。缺的是把“agent 正在这页做什么”画在页面上（Kaze 的 `browser/agent-edge.ts`、`agent-dock-view.ts`、`agent-cursor-view.ts`），比再造一个浏览器功能的心智负担低。

次优：登录状态追踪（L，见浏览器核心 #5）与 Profiles 二阶段（见 Profiles 组）。它们价值高，但都依赖后台网络/身份模型，排在上面五项之后更稳。

---

## 一、浏览器核心

按用户价值排序。

| 功能 | Kaze 出处（文件 / CHANGELOG） | Aster 现状 | 实现要点（机制） | 工作量 | 依赖 |
|---|---|---|---|---|---|
| **私有窗口**（每窗独立内存 session，对扩展/agent/历史不可见） | `src/main/browser/browser-window.ts`（`isPrivate`、窗口自有 session）；`src/main/browser/browser.ts:regularWindows`；README Features；CHANGELOG 0.39.0（WebRTC 覆盖私密窗） | **部分**：只有同窗隐私标签（`tabs:newPrivate`，`aster-private` 无 `persist:` 前缀），所有隐私标签共享一个 session；agent 的每个标签工具都先按 `tool-tab-access.ts` 的表解析目标；`readsContent` 的分支再由 `tool-tab-guard.ts` 拒绝私密标签并校验 `accessibleToAgent`（无 `tabId` 也先落到 active tab 再判），但没有独立窗口 | 窗口构造时选内存 session 并在 `BrowserWindow` 上标记；扩展、历史、agent 工具、保存/恢复都只遍历“regular windows”；窗口关闭即销毁 session，不落盘 | L | 需要窗口管理器（下一项） |
| **Little Windows / 多窗口**（系统链接、扩展 popup、窗口间移动标签） | `src/main/browser/browser.ts:openLittleWindow`、`moveToKaze`、`regularWindows`；`src/main/handlers/window-for.ts`；CHANGELOG 0.38.0、0.42.0（外部链接开进 Little Window） | **缺失**：单一 `BrowserWindow`（`index.ts:createWindow`）；`setWindowOpenHandler` 一律在当前窗口开新标签（`browser-manager.ts:2097`）；`second-instance` 不解析 argv 链接 | 窗口注册表按 kind（regular/private/little）区分；Little Window 单页、居中当前显示器、不进入恢复列表；“Open in Kaze”把页并回最近使用的 regular window；系统第二条命令行参数路由到窗口或 Little Window | L | 与私有窗口同一批；session/状态需按窗口切分 |
| **全量导入**（Chrome/Edge/Brave/Vivaldi/Arc/Dia：书签、历史、cookie、打开的标签、扩展、多 profile、Arc spaces） | `src/main/import/importer.ts`、`cookies.ts`、`snss.ts`、`arc.ts`、`sources.ts`；CHANGELOG 0.43.0（一次导多个 profile）、0.39.0（Arc profiles）、0.40.0（扩展带设置） | **部分**：只支持 Chrome/Edge 书签与历史（`browser-import.ts`、`history-import.ts`、`import-settings.tsx`）；cookie、打开标签、扩展、其他浏览器均无 | 读源浏览器 `Local State` 枚举 profile；cookie 用 Chromium 加密格式解密后经 CDP `Network.setCookie` 写入（保住 partition/priority）；`Session_*` 按 SNSS 指令流回放成窗口/标签/组；Arc 的 sidebar 映射成 spaces + pins；扩展按源 profile 的 prefs 安装并迁移 storage | L | 扩展导入依赖扩展框架；profile 导入依赖 Profiles 二阶段 |
| **媒体嗅探 + 视频/音频下载**（页面里有什么可下、按清晰度选、yt-dlp/ffmpeg） | `src/main/media/media-sniffer.ts`、`media-manager.ts`、`media-tools.ts`、`ytdlp.ts`；CHANGELOG 0.43.0（工具准备超时）、0.42.0（媒体工具“总是允许”） | **缺失**：只有普通 `download-store.ts`；全仓无 `ytdlp`/`ffmpeg`/媒体嗅探 | 在主 session 的 `webRequest` 上按 MIME/扩展名收媒体项，HLS/DASH 解析 master 取清晰度；下载任务并入现有下载列表；外部工具首次使用时下载并校验，命令执行走权限卡，可记住“无沙箱运行/写下载目录外”两类授权 | L | 外部二进制分发/校验；权限卡模型（已有） |
| **登录状态追踪（Sign-ins）**（站点是否仍认识你、续期、到期） | `src/main/signins/signins.ts`、`tester.ts`；`src/renderer/src/views/pages/signins-page.tsx`；CHANGELOG 0.38.0（按“页面是否还显示你”判断）、0.42.0（检查复用空 session） | **部分**：`login-state.ts` 是纯推断 + 一个 IPC（`index.ts:3312`），没有定时检查、续期、页面、身份证据 | 记录登录 cookie 的 name/domain/expiry 与“登录时页面展示的独有身份”；每 2 小时用一个复用的空 session 对照读取，cookie 变化立即检查；结论带可核对证据（cookie 名），永不写 cookie 值 | L | 后台网络与隐私边界；Profiles（按 profile 存） |
| **整页翻译为页内替换**（保留排版、站点规则、进度、语言检测） | `src/main/translate/translate-manager.ts`、`machine.ts`；CHANGELOG 0.38.0（保留段落内格式）、0.42.0（只在网页与子 frame 运行） | **部分**：有整页提取，但结果是独立页 `aster://translate`（`openPageTranslation`、`translate-page.ts`），不改写原页；`detectLanguage` 已有 | 在页面内按块遍历文本节点，翻译后写回并保留 span/strong/链接；站点级开关与“本页不译”；进度浮层 + 逐块失败降级；只对 http(s) 主 frame/子 frame 生效 | L | 现有翻译 provider 与 selection 管道 |
| **自动画中画**（离开正在播放的标签时把视频浮起，回来落回） | `src/main/browser/auto-pip.ts`；CHANGELOG 早期 PiP 修复 | **缺失**：无 `pictureInPicture` 命中 | 切换标签时在隔离 world 里找“正在响、够大、非静音、页面未禁”的视频，`requestPictureInPicture()`；记住是自己触发的，回来时 `exitPictureInPicture()`；页面/用户自己开的 PiP 不碰 | S | 无 |
| **悬浮侧栏**（侧栏隐藏时指针停在窗口左缘，侧栏以卡片滑出） | `src/main/browser/sidebar-float-view.ts`；CHANGELOG 0.39.0、0.43.0（窄窗按钮/停靠） | **缺失**：只有停靠侧栏；无悬浮层、无边缘热区 | 一个覆盖窗口左侧的透明 view 承载同一套侧栏 UI；指针在边缘停留即滑入，离开延时滑出；Esc 关闭且指针未离开边缘前不再弹；拖拽/菜单打开时不收；与停靠切换同一帧完成 | M | 侧栏 UI 复用；overlay view 基础设施（Quick Look 已有） |
| **崩溃恢复退避**（同一页面反复崩溃时停止自动重载并显示崩溃页） | `src/main/lib/crash-loop.ts`；`src/main/browser/tab.ts`（`CRASHED`） | **部分**：`render-process-gone` 只置 `crashed`（`browser-manager.ts:2088`），无退避、无自动恢复、无 sad tab | 记录 60 秒窗口内崩溃次数，恢复间隔 300ms 起翻倍；超过 3 次不再自动拉起，渲染错误页给“重新加载”；用户手动 Reload 清空计数 | M | 错误页（已有）；会话恢复（已有） |
| **页面边缘色 / 首绘底色**（按站点 theme-color 或页面背景预涂，避免白闪） | `src/main/browser/edge-color.ts`、`paint.ts` | **缺失**：窗口只有统一 backboard；无按站点的首绘颜色 | 首绘前从主 frame 读 `theme-color` 与 html/body 计算背景，按 origin 记住；页面视图创建时先填该色，会话恢复/分屏滑动时也用它填空隙 | S | 无 |
| **后台标签截图兜底**（屏幕外的标签也能被 agent/扩展截图） | `src/main/browser/hidden-screenshot.ts`、`tab-capture.ts` | **部分**：`screenshotTab` 直接 `capturePage()`（`browser-manager.ts:1625`），后台/遮挡时可能永不返回 | 代理 `webContents.debugger.sendCommand` 的 `Page.captureScreenshot`：隐藏页改用 `capturePage(..., { stayHidden: true })` 并加超时；需要 clip/JPEG/WebP 或页面在前台时仍走 CDP | S | 无 |
| **站点信息面板的证书事实**（subject/issuer/有效期/指纹） | `src/main/browser/site-trust.ts`、`handlers/site-info.ts`、`views/overlay/site-info-popover.tsx`；CHANGELOG 0.37.0 | **部分**：`site-panel.tsx` + `site-trust.ts` 形状齐全，但证书事实从未采集（`site-trust.ts` 文件头自述 `certificate: null` 是常态） | 用 `session.setCertificateVerifyProc` 拿请求的 certificate + verification（`-3` 保留 Chromium 判定），按 tab 缓存最近证书；`app.on('certificate-error')` 只作为“失败”的负信息，不能当“安全” | M | Electron 版本行为；可能需要回退方案 |
| **代理 WebRTC 策略**（只允许公网/只走代理，防止泄漏真实地址） | `src/main/browser/browser.ts`（`webRtcPolicy`）；CHANGELOG 0.39.0 | **缺失**：无 `WebRTC` 命中；代理只作用于 session | 对每个 session（默认、profile、私密）设置 Chromium 的 WebRTC IP handling policy；设置项持久化，新 session 创建时统一应用 | S | 代理/session 分层（已有） |
| **标签自动清理 / Recently Cleaned**（按时间把不用的标签移出列表，可找回） | `src/main/browser/sidebar-pins.ts`（`CLEAN_AFTER_MS` 扫描）、`views/pages/recently-cleaned.tsx`；CHANGELOG 0.39.0 | **部分**：`cleanAfterMinutes` + `suspendIdleTabs` 会把闲置标签挂起（`browser-manager.ts:1486`），但标签仍留在列表里、原地重载；没有“移出列表”的归档与 Recently Cleaned 找回页 | 每 5 分钟扫描各窗口的非固定、非活动标签，超过阈值从标签列表移除并记入“已清理”存储（url/title/时间）；页面列出并支持恢复；与挂起策略互斥 | M | 标签生命周期（已有）、archive 存储 |
| **标签 hover card 完整信息**（截图 + 标题/宿主 + agent 状态/休眠/播放 + 内存） | `src/main/browser/hover-card-view.ts`、`page-previews.ts`、`page-tip.ts`；CHANGELOG 0.38.0（#68） | **部分**：`peek.tsx` 只有 640px 截图与标题，无宿主、状态行、内存；页面上的 tooltip 仍可能被原生页盖住 | 卡片数据由 main 填（截图缓存 + tab 状态 + process memory）；卡片改为独立 overlay view，避免被页面 view 覆盖；page 边缘的 tooltip 也走同一层 | S | hover overlay（Quick Look 已有） |
| **双指滑动前进/后退** | CHANGELOG（Swipe between pages）；`src/main/browser/page-slide.ts` 的切换舞台 | **缺失**：无 `swipe` 命中 | 监听页面/窗口的水平手势，达到阈值触发 `goBack/goForward`；页面自身可横滚（轮播、地图）时不抢；跟随系统“在页面间轻扫”设置 | S | 平台手势支持不确定，需先在 Windows 触摸板验证 |

## 二、Agent

| 功能 | Kaze 出处（文件 / CHANGELOG） | Aster 现状 | 实现要点（机制） | 工作量 | 依赖 |
|---|---|---|---|---|---|
| **Agent 页面可视层**（页面边缘光 + 底部 dock：步骤/Stop/接管 + 虚拟光标） | `src/main/browser/agent-edge.ts`、`agent-dock-view.ts`、`agent-cursor-view.ts`、`agent-pointer.ts`；CHANGELOG 0.42.0（dock 与页面层级） | **缺失**：只有标签行状态词与 `shared/agent-presence.ts` 状态机；无 overlay 视图（`agent-cursor`/`edge`/`dock` 全仓 0 命中） | 三个独立的透明 `WebContentsView`：边缘光按页面圆角绘制，dock 居中于页脚（步骤、Stop、Take over），光标从 CDP 的 `Input.dispatchMouseEvent` 读点并平滑移动；全部不抢焦点，页面全屏时隐藏 | L | 接管/交还（已有）；overlay 视图（Quick Look 已有）；agent 工具需走 CDP 或等价输入通道 |
| **子 agent（delegate / subagents）** | `src/agent/subagents.ts`、`src/shared/agent.ts`（`SubagentInfo`、`subagent.stop`）；`tool-row.tsx:DelegateRow` | **缺失**：只有 `subagent` 模型设置项（`agent-models.ts`），无 delegate 工具、无并行 helper、无逐 helper 停止 | `delegate` 工具接收 1–4 个子任务，最多 3 个并发；每个 helper 是独立会话（浏览器/网页/技能工具，但不能再 delegate）；各自的背景标签分组；结果汇总回主 agent，进度以 tool update 流到面板 | L | 引擎抽象（已有）；agent 后台标签/分组（已有） |
| **Agent 系统通知**（“需要你”“做完了”） | `src/main/agent/agent-notifications.ts` | **缺失**：全仓只有标签队列通知；无 agent 通知 | 两种情况：权限卡/页面提问出现在 agent 工作的标签、且窗口不在前台；以及运行 ≥20 秒的回复完成且窗口不在前台。点通知把窗口/标签/卡片带到前台，不提供“允许”按钮 | S | 权限卡（已有）；窗口前台状态 |
| **浮动/展开 agent 面板 + 临时会话 + 置顶会话** | `src/main/browser/agent-float-view.ts`；`views/overlay/floating-agent.tsx`；CHANGELOG 0.38.0（⋯ 菜单）、0.38.0（置顶会话）、早期（临时会话） | **缺失/部分**：面板只有固定停靠与开/关（`settings.agentPanel`）；无浮动卡片、无临时会话、无置顶会话行 | 浮动卡片是一个覆盖页面的透明 view，定位在页面右下角并跟随布局；会话模型加 `temporary`（不落盘、不进历史/Activity）与 `pinned`（头部 pills + 历史排序）；草稿随面板形态切换保留 | M | agent 会话存储（已有）；overlay 视图 |
| **Run tabs offer**（回复下方“关闭本次打开的标签”，带 Undo） | `src/shared/ipc.ts`（`agent:runTabs`/`closeRunTabs`/`keepRunTabs`）、`agent-presence.ts` | **缺失**：无 `runTabs` 通道/UI | 每次运行记录 agent 打开的标签 id 集合，绑定到回复；回复下给“关闭 N 个标签/保留”；关闭走现有批量关闭 + Undo 快照；用户已接管/固定的标签不纳入 | S | agent 标签分组（已有）；Undo（已有） |
| **Web 搜索工具（web_search）** | `src/agent/search-providers.ts`、`browser-tools.ts`；README Agent | **缺失**：agent 工具表只有浏览器工具 + skills + confirm_action，无搜索 | 接一个可配置的搜索 provider，结果作为 tool result 返回标题/url/摘要；无 key 时工具从表里消失并在设置页说明；与 `fetch_page` 组合成“先搜后读” | M | provider/key 配置 |
| **选中文本的解释 / 提问 / 写入**（selection bar 全动作） | `src/main/browser/selection-bar-view.ts`、`src/shared/ipc.ts`（`write:apply`、explain）；CHANGELOG 0.41.0、0.42.0 | **部分**：选择条只有复制、翻译、本站隐藏（`index.ts:2210-2213`），无“解释/问 Kaze/在输入框里写” | 选中文本作为上下文发起一次 agent 请求；结果在页面上的卡片展示；`write:apply` 支持 replace/insert/after，写回当前聚焦的可编辑域；密码框拒绝 | M | 选择条（已有）；agent 运行通道（已有） |
| **Agent 改设置 / 建定时任务工具** | `src/agent/settings-tools.ts`（`settings_get`/`settings_set`）、`src/agent/scheduled.ts`（`schedule_*`） | **缺失**：agent 无 settings/schedule 工具 | 工具表加受控的设置读写（白名单键 + 旧值返回 + Undo）与定时任务 CRUD；高风险设置（provider/key、远程访问）仍要求确认；每次变更写审计 | M | **权限模型需 owner 拍板**（Aster 现有边界是 agent 不改本机设置） |
| **外部 agent 本地接入 + 控制指示** | `src/main/integrations/external-agents.ts`、`launcher.ts`、`agent-control.ts`、`browsermcp.ts`；CHANGELOG 0.39.0（关着也能应桥）、0.41.0（后台切标签不抢前台 #64） | **缺失/部分**：有 Remote access（外部经隧道连进来）与“外部工具 MCP”（Aster 用外部 server），但没有本地 stable launcher、没有 Claude Code/Codex 配置自动写入、没有 “X 正在控制 Aster · Stop” 指示 | 生成 `userData/bin/aster-mcp` 稳定启动器并写入各客户端配置；本机 socket 上区分 Aster 自己的 agent 与外部会话；首个工具调用才计“控制中”，空闲 30s 结束、再显示 3s；Stop 结束外部会话 | L | Remote access 的权限裁剪（已有，可复用） |

## 三、扩展

| 功能 | Kaze 出处（文件 / CHANGELOG） | Aster 现状 | 实现要点（机制） | 工作量 | 依赖 |
|---|---|---|---|---|---|
| **`chrome.sidePanel` 真实 UI** | `src/main/browser/side-panels.ts`、`crx-shims.ts`；README Features | **缺失**：shim 明确抛错“Aster has no side panel”（`extensions/shims.ts:303`） | 侧栏宿主复用 agent 侧栏位置；按扩展存 `default_path`/`enabled`/`openPanelOnActionClick`；`setOptions/setPanelBehavior/getOptions` 落到 per-extension 状态；面板页在该扩展 origin 上加载 | M | 扩展框架（已有）；侧栏 UI |
| **扩展 per profile** | `src/main/browser/profile-extensions.ts`；CHANGELOG 0.39.0 | **缺失**：扩展只在 Default profile 生效（`browser-manager.ts:407-409` 按 profile 跳过） | 每个 profile 一套 ExtensionManager/DNR/manager 路径与 chrome.* host；扩展只看到本 profile 的窗口与标签；删除 profile 时连同扩展数据一起清 | L | Profiles 二阶段；扩展框架 |
| **导入扩展时带设置与数据** | `src/main/import/extension-data.ts`、`import/extensions.ts`；CHANGELOG 0.40.0 | **缺失**：导入不安装扩展，更没有 prefs/storage 迁移 | 读源 profile 的 `Secure Preferences`/`Preferences` 中扩展状态（enable/ pinned/ order），安装后写回 `storage.local`/`storage.sync` 与设置；按源版本告知“更新”而非“新安装”，避免重写默认值 | M | 扩展导入；storage.sync（已有） |
| **`chrome.tabs` 的 groupId 与标签管理语义** | `src/main/browser/extension-tabs.ts`；CHANGELOG 0.42.0（#112） | **部分**：`tabGroups` 与 `tabs.group` 可用，但 `tabs.query` 返回的标签没有 `groupId`（`docs/extensions-phase2.md` 自述） | 在构造 chrome.tabs.Tab 时补 `groupId/index/pinned/discarded/pendingUrl`；新地址在 commit 时上报；`onMoved/onAttached/onDetached/onHighlighted` 接上真实标签事件 | S | 扩展 host 的标签快照 |
| **扩展的代理认证（`webRequest.onAuthRequired`）** | `src/main/browser/auth-providers.ts`；CHANGELOG 0.39.0、0.40.0 | **缺失**：无 `onAuthRequired` 通路；带密码代理只能靠应用自己问 | 在 `session` 的 `login` 事件里先问有权限的扩展（webRequest + webRequestAuthProvider/Blocking）；扩展给凭据则用，cancel 则取消，无人应答再问用户；首次拒绝后不要循环 | S | 扩展 shim 事件；代理设置（已有） |
| **DNR 命中上报（`getMatchedRules` / `onRuleMatchedDebug`）** | `src/main/dnr/dnr-manager.ts`；`docs/extension-compatibility.md` | **部分**：规则生效，但 `getMatchedRules` 恒空、`onRuleMatchedDebug` 不触发 | 在规则匹配处按扩展与 ruleId 计数并保留最近命中；`getMatchedRules` 返回带 tabId/时间的结果；debug 事件只对 devmode 监听者发送 | S | DNR 引擎（已有） |

## 四、Profiles

| 功能 | Kaze 出处（文件 / CHANGELOG） | Aster 现状 | 实现要点（机制） | 工作量 | 依赖 |
|---|---|---|---|---|---|
| **历史 / 书签 / 站点搜索 per profile** | `src/main/browser/profile-data.ts`；CHANGELOG 0.39.0 | **缺失**：`history-store.ts`、`bookmark-store.ts`、`site-search-store.ts` 都是全局单文件；只有权限是 per profile（`browser-manager.ts:permissionStoreFor`） | 每个 profile 一组 store，路径用 `profileDataPath`（`Profiles/<id>/…`，Default 保持旧路径）；每个读写入口带 profileId，标签/内部页取所在 profile，命令面板取当前空间 profile；Default 迁移零改动 | L | Profiles phase 1（已有） |
| **Favorites / pins per profile** | `src/main/browser/pins.ts`（`favoritesOf`/`withFavorites`）、`sidebar-pins.ts`；CHANGELOG 0.39.0 | **缺失**：pins 与固定项是全局的 | Favorites 树按 profile 存；空间固定列表仍按空间，但空间属于 profile；跨 profile 移动 Favorite 时复制而非共享；删除 profile 清掉它的 Favorites | M | Favorites 数据模型；Profiles 一阶段 |
| **搜索引擎 / 标签清理 per profile** | `src/main/browser/profile-data.ts`、`sidebar-pins.ts`；CHANGELOG 0.39.0 | **缺失**：搜索直接用 DuckDuckGo，且是硬编码（`browser-manager.ts:2402`），没有搜索引擎设置；清理规则也没有 profile 维度 | 每个 profile 存自己的搜索模板与 default search；清理规则（多久归档、保留 pinned）按 profile 存；新 profile 继承 Default 的初始值而不是共享对象 | S | 标签自动清理（见浏览器核心）；Profiles |
| **导入来源 profile 到指定 profile** | `src/main/import/importer.ts`；CHANGELOG 0.43.0 | **缺失**：没有 profile 导入；Aster profile 只能新建/改名/删除 | 导入向导列出源浏览器的每个 profile，勾选多个；首个落到 Default，其余按名字新建 Aster profile；结果按 profile 分组显示；同名冲突先询问 | M | 全量导入；Profiles 数据 |

## 五、Skills

| 功能 | Kaze 出处（文件 / CHANGELOG） | Aster 现状（`e73b5ce` 重写） | Kaze 的机制 | 工作量 | 依赖 |
|---|---|---|---|---|---|
| **站点知识（agent 学到的站点笔记，可编辑并复用于下次）** | `kaze@0.43.0 app.asar :\src\main\skills\skill-store.ts`；`kaze@0.43.0 app.asar :\src\renderer\src\views\pages\skills\skill-editor.tsx` 的 “What the agent has noted”；CHANGELOG 0.38.0、0.41.0 | **已对齐（`35e3ba7`）**。`src/agent/site-learning.ts` 就是 Kaze 那套：一次跑满 `MIN_CALLS=4` 次工具调用或一次失败后，由后台模型把该站点笔记整体重写；每行带最后确认日期，`STALE_DAYS=90` 未确认的行退场；每站点一个普通站点技能（frontmatter 带 `sites`、不带 `inputs`），与技能同目录同编辑器；`DAILY_TOKENS=3_000_000` 日预算 + 空闲任务队列（`site-jobs.ts`）；`site-lessons.ts` 给技能页“agent 对网站的了解”出列表。**用户可编辑**：列表行点了跳到“我的技能”并选中该文件，正文就是那个 `textarea` 编辑器 | 笔记不入单独存储，直接是技能文件；只有 agent 自己的消息被读，从不读人的浏览历史 | — | — |
| **录制点击/输入** | `kaze@0.43.0 app.asar :\src\main\skills\skill-recorder.ts`（`install()`/`drain()`、`RECORD_WORLD=1901`）；CHANGELOG 录制技能 | **本 lane 补齐（`lane-skills-parity`）**。步骤模型七种动作与 `[[secret]]` 占位原本就有，缺的是页面侧采集；现在 `main/record-script.ts` 在独立 world（`RECORD_WORLD=1901`）里监听 click/change/focusout/keydown-Enter/submit，`preload/page-recorder.ts` 中继到 `aster:record:step`，`index.ts` 在录制期间才接收（`SkillRecorderSession.push` 里再按 `recordStep` 判合法性）；录制开始/结束开关 `BrowserManager.setRecordingCapture`，**私有标签永不安装** | 页面只报“我点了哪个控件（tag/id/name/role/可读标签）”，不报页面文本、不生成 CSS 路径；密码字段只报 `secret: true`；只收 `isTrusted` 事件（否则页面自己合成的点击会写进技能） | — | — |
| **技能定时（“每个工作日 9 点跑这个技能”）** | `kaze@0.43.0 app.asar :\src\main\scheduled\scheduler.ts`、`:\src\agent\scheduled.ts`；CHANGELOG 0.40.0 | **已对齐（`35e3ba7`）**。`src/main/skill-schedule-runner.ts` + `shared/skill-schedule.ts` + `renderer/skill-schedule-picker.tsx`：`SKILL.md` frontmatter 的 `schedule: {freq, hour, minute}`，到期写 `.skill-schedules.json` 的 `lastRunAt`（写的是“开始之前”，所以不会重复跑），技能页的邀请卡与录制卡都能选习惯（每天/工作日/关闭） | 定时不是 cron：一个 runner 按“到期且今天没跑过”决定，结果作为一次普通 agent 会话 | — | — |

## 五之二、Skills 还没对齐的部分（同一基线，四件小事）

| 项 | Kaze 出处 | 现状 | 说明 |
|---|---|---|---|
| **观察卡的时间范围 + 频次** | `kaze@0.43.0 app.asar :\src\renderer\src\views\overlay\skill-offer-popover.tsx`、`:\src\shared\skill-suggestions.ts` | **本 lane 补齐**：`SuggestionOffer` 带 `firstAt`/`lastAt`，`offerWhy()` 一处生成“11/25 到 12/03 之间你问了我 6 次这类问题：”，技能页与回复下的卡共用；单日另有两条文案。地址栏那条仍用“最近 30 天”（它的数是 `recentCount`，与全时段 `count` 不是一个总体） | 数据本来就有（`SuggestionRecord`），缺的是卡片口径 |
| **录制器“说得出录了什么”** | `kaze@0.43.0 app.asar :\src\main\skills\skill-recorder.ts` 的 `describeSteps` | **未做**：我们的报告在 `skill-recorder.ts` 的 `describeStep`（人读那一半），但没有 Kaze 那种“连续同一页的导航只记一次”的折叠 | 想对齐再加，不影响回放 |
| **录制完给模型的那段话** | 同上 `describeSteps` | **部分**：文件里两半（列表 + JSON）已有，模型只读列表 | 可以另议 |
| **真窗口验证** | — | **未做**：本 lane 的页面采集没有任何真窗口读数，只有单元测试（协议/中继/脚本字符串） | 合并前需由验证线开一次窗口：开始录制 → 点一个按钮 → 填一个字段 → 停止 → 看步骤条数与动作类型 |

## 六、其它

| 功能 | Kaze 出处（文件 / CHANGELOG） | Aster 现状 | 实现要点（机制） | 工作量 | 依赖 |
|---|---|---|---|---|---|
| **定时任务执行器 + 通知** | `src/main/scheduled/scheduler.ts`、`schedule-store.ts`；CHANGELOG 0.40.0 | **部分**：`ScheduledStore` + 设置页 + `scheduler.ts` 的纯规划都有，但 `index.ts` 只 import `ScheduledStore`，**没有执行器/定时器/通知**；HANDOFF 也记录“no executor runs them yet” | 主进程每分钟 tick：过期多个只跑最近一个并把其余计为 skipped（不补跑）；到点创建 agent 会话或打开 URL；结果/错过数用系统通知与页面状态行说明；系统睡眠唤醒后按本地时钟重算 | M | agent 运行通道；通知 |
| **语音输入（STT）** | `src/agent/speech.ts`；CHANGELOG 0.38.0（DeepSeek 语音） | **缺失**：无语音/转写相关实现 | 设置里选 provider（复用 agent key 或单独 key）；录音切片上传，转写结果写进 composer；语言可由音频判定；失败给原因而不是静默无文本 | M | provider 配置；麦克风权限（已有） |
| **自动更新下载与安装** | `src/main/update/updater.ts`；CHANGELOG 0.41.0（等到重启的旧版本会被更新版替换） | **部分**：`update.ts` 只读 feed、比较版本、给出下载链接（文件头明确“不是 auto-updater”） | electron-updater 或自建：启动后与每 4 小时检查，后台下载，退出时安装或“Restart to update”；已下载的旧版本被更新版本替换；开发版/无法替换的安装方式明确说“不更新” | M | **依赖签名与发布管线**；没有签名只能做“检查+提示” |

---

## 已核对对齐（防重复，不出现在上面的清单里）

以下项在 Aster 里有实现且有调用点，不再列为缺口。

| 项 | Aster 证据 |
|---|---|
| `fetch_page`（无标签读网页、SSRF/大小/超时限制） | `src/agent/fetch-page.ts`、`src/agent/index.ts` 工具表 |
| 接管 / 交还（take over / hand back） | `browser-manager.ts` 所有权、`shared/agent-presence.ts`、`chrome.tsx` 标签行 |
| 多引擎（pi / Direct / Claude Code / Codex，运行中拒绝切换、分支） | `src/agent/engines/*`、`src/shared/engines.ts`、`ARCHITECTURE.md` |
| 扩展框架 phase 1/2（安装、DNR、订阅、offscreen、identity.launchWebAuthFlow、debugger、tabGroups、storage.sync、原生消息、工具栏按钮） | `src/main/extensions/*`、`docs/extensions-phase2.md` |
| Profiles phase 1（独立 session、权限、空间归属、删除迁回 Default） | `src/shared/profiles.ts`、`profile-store.ts`、`session-partition.ts` |
| Skills 市场（索引、版本、手改保护、来源图标） | `src/main/skill-market.ts`、`skill-market-view.tsx` |
| Quick Look（链接卡片、Open as tab、页面后退+遮罩） | `src/main/quick-look-view.ts`、`shared/quick-look.ts` |
| 翻译（选中文本、语言检测、降级说明） | `src/main/translate.ts`、`translate-page.ts` |
| 主题 / 动效 / i18n | `apply-appearance.ts`、`motion.ts`、`i18n.ts` |
| Remote access（Cloudflare 隧道、Profile 裁剪、key、审计） | `docs/remote-access.md` |
| Warn Before Quitting | `src/main/quit-hold.ts`、`quit-warning.tsx` |
| favicon 管道 | `src/main/favicon-store.ts`（内容哈希、400 origins/24MB） |
| 书签 / 下载 / 错误页 | `bookmark-store.ts`、`download-store.ts`、`error-page.ts` |
| Activity 摘要（注意力度量、线程、笔记、日志） | `src/main/activity-*.ts`、`activity-page.ts` |
| 技能运行卡片 | `skill-run-card.tsx`、`shared/skill-run.ts` |
| 分屏 / 标签组 / 固定 / 空间 / 多选标签 / 关闭撤销 | `split-layout.ts`、`shared/tab-groups.ts`、`pins.tsx`、`spaces-store.ts`、`tab-selection.ts` |
| 地址栏联想（历史 + 搜索引擎）、站点内搜索学习、命令面板 | `search-suggestions.ts`、`site-search.ts`、`command-palette.tsx` |
| 页面内查找 / 缩放 / 阅读模式 / 链接状态条 / CPU 告警 / 页面无响应 | `find-bar.tsx`、`zoom.ts`、`reader.ts`、`link-status-view.ts`、`cpu-monitor.ts`、`page-hang.ts` |
| 标签休眠 | `tab-sleep.ts`、`index.ts` 每 60s `suspendIdleTabs` |
| 广告拦截（自建引擎 + DNR + 订阅） | `adblock*.ts`、`extensions/dnr/*` |
| 权限卡 / 记住低风险动作 / 导航撤回 | `browser-manager.ts`、`permission-store.ts` |
| 默认浏览器 / 应用菜单 / 会话恢复 / 窗口状态 | `index.ts`（`aster:defaultBrowser:status`）、`app-menu.ts`、`session-partition.ts`、`window-state.ts` |
| 首启向导 / 导入条目（书签+历史） | `first-run.tsx`、`import-settings.tsx` |
| 外部工具 MCP（Aster 作为 MCP client） | `src/agent/mcp*.ts`、`mcp-settings.tsx` |

## 明确不建议照搬 / 需 owner 决定

- **agent 改设置（`settings_set`）**：Aster 现在的安全边界是 “agent 只通过浏览器工具改浏览器”，加入设置写入会扩大被页面内容诱导的面；建议先出权限模型（白名单 + 确认 + Undo）再实现。
- **自动更新安装**：没有签名与稳定发布管线时，做“自动安装”只是把不可验证的代码装到用户机器上；先做检查提示，签名到位后再开安装。
- **进程级反检测 / 自建 Electron 分支**：Kaze 用 fork 的 Electron 改 C++ 行为（Chrome UA、原生 `window.chrome`、权限提示、手势）。Aster 已用 `browser-identity.ts` 从脚本层对齐主要可观测面，不建议为此维护 Electron fork。
- **`identity.getAuthToken`**：Kaze 与 Aster 都明确拒绝（需要 Chrome 自己的 OAuth client）；保持拒绝，不列为缺口。
- **已有技能卡片的「运行」vs Kaze 的「试一下」**：有意偏离。Kaze 两处都叫「试一下」，Aster 只有
  offer 卡片叫「试一下」（`skills.offer.tryIt`），已有技能卡片叫「运行」（`skills.run`）。理由：offer 的
  「试一下」带一个副作用——写盘 + 可撤销；已有技能的「运行」没有可撤销的东西。同一个词盖住两种副作用，
  就是让标签说谎。对齐时不要把它当漏项改回去。
- **DNR 30k 静态规则上限 / cosmetic filtering**：Aster 的过滤器子集已写明；这属于引擎能力边界，不是功能对齐项，另立评估。

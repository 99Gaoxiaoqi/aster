# `src/main/browser-manager.ts` 八列分段表（2,792 行）

> 作者 @Aster_dev · 卡 `#133` 第一步 · 基线 `e155a0a`（树 `3e4baa2b`）· **写这张表之前没有动任何代码**
> 数分两种，不混：**量** = 脚本印的；**判** = 我读完那一段写的一句话。
> 段的边界与调用点来自 `scripts/segments.mjs`（`#127` 修好之后的那一版），逻辑行来自 `scripts/arch-gates.mjs` 的
> `logicLines`：运行时把该函数体从闸文件里取出执行，并用闸自己印的 `src/main/index.ts = 1,746` 做交叉校验。
> 两个都不是我另写的一份。
>
> **两处换了基线（`#134`）**：第 4 行拆成 `4a–4d`、§0 ③ 与 §3 里同一段的行号，是按 `31838b2`（已含 `c929ea4`）量的；
> 其余各行仍是 `e155a0a` 的读数，没有重测。混基线的地方都在行内标了树。
> **`#166`（2026-12-14）**：page tools A 段（截图 / 阅读器 / 翻译 17 个方法）搬去 `src/main/page-tools.ts`，本表全表重测到 `2761a0d`，第 10 行改写成剩下来的 agent 标签三件套。
> **`#170`（2026-12-14）**：agent 标签三件套搬去 `src/main/agent-tabs.ts`，全表重测到 `99c313b`；第 10 行不再是"待搬"的段，留作历史。

## 0. 先说四条，它们都影响"分几刀"

```text
① 冻结值已等于现状，增长会红
   arch-gates 里 `main/browser-manager.ts` 冻结在 **1,877** 逻辑行；同一把尺子现量也是 **1,877**（raw 2,792）。
   `#154/#155` 之后这是等式检查：冻结值和实测值不等就红，不再有“73 行余量”这回事。

② 12 段里没有"免费的一刀"
   生成器对每一段给的判据都是"需先设计端口"。原因不是段分得不好：**每一段的公开方法都有文件外调用点**，
   最少的一段也是 1 处（`sleepCandidates` → `src/main/ipc/sleep.ts`）。
   ⇒ 所以分刀的收益要从"要搬几个字段、要改几个调用点"算，不能从"有没有跨段调用"算。

③ 缝还在最上面
   最便宜的内部边界在 `setShortcutBinder` 之后（第 276 行；`e155a0a` 时是 429，`c929ea4` 加两行 import，此后两次搬刀净减 2）：0 个跨段调用，左边 3 个方法、右边 135 个。
   中位边界跨 59 个调用 —— 一个中部有缝的文件，中位边界不该是 58。

④ 同一段有两个"行数"，都对，别互相替代
   区间长度（本表 ②）：右闭 − 左闭 + 1，含方法之间的空行与注释 —— 搬的时候这些一起搬。
   方法行数之和：生成器 doc 表里印的那个（例：271–406 印 50，区间长度是 136）。
```

### `#161` 实测（selection overlay）

```text
整段 1016-1145 搬走 130 raw / 100 logic，随段常量 SELECTION_WORLD 3 raw / 1 logic。
BrowserManager 实测 3,607 raw / 2,484 logic → 3,512 raw / 2,415 logic：净减 95 raw / 69 logic
（diff 30 added / 125 removed raw；29 added / 98 removed logic）。
稿子原估 90/60，少算的 5/9 来自三个状态读口：hasCard / parentTabId / setVisible；
它们被 refreshAgentOverlay、noteAgentPoint、closeTab、bindTab、setPageHidden 五处消费。
```

### `#178` 实测（presence 与挂起策略）

```text
搬走 7 方法 91 logic → src/main/tab-presence.ts（212 raw / 120 logic）
browser-manager 2,915 raw / 1,949 logic → 2,792 raw / 1,877 logic：净减 123 raw / 72 logic
（diff 23 added / 146 removed raw；manager 侧新增 = 5 个一行委托 + 1 个 9 行构造 + import/再导出）
端口 7 项（#177 稿写了 5，读这 7 个方法多出 2）：store 已有对象 · behaviourSource / splitId 已有字段
· closeTab / emitPresence / refreshAgentOverlay / publish 已有方法 ⇒ 现造适配器 0 类、0 行；构造处 9 行
兑现率 = 72 / 120 = 0.60（按搬走的 91 logic 算 0.79）⇒ "端口是已有对象"那一档成立
注入三条：去 emitPresence ⇒ 只红「each real presence move」；去 minutes<=0 ⇒ 只红「setting is off」；
holdsInput 写死 false ⇒ 只红「holding unsent input」
```

## 1. 表

行号区间左闭右闭，取自 `4bdc432:src/main/browser-manager.ts`（`#178` 全表重测：presence 与挂起策略的 7 个方法搬进 `src/main/tab-presence.ts`，第 9 段整体上移 7–9 行；`#176` 时 tabs/activeId/presence/hang/groups 与六个查找口搬进 `src/main/tab-store.ts`。更早的 `a5c96ca` / `99c313b` / `2761a0d` / `8114534` / `e155a0a` / `31838b2` 读数见开头的说明）。`共享字段` 见第 2 节 ⑧ 的口径。

| # | ① 段名 | ② raw 行数 | ③ 逻辑行（闸口径） | ④ 这段干什么 | ⑤ 谁在用（源码 / 测试 / 外部调用点） | ⑥ 入向（文件内 / 文件外） | ⑦ 可搬性 | ⑧ 约束 |
|---|---|---|---|---|---|---|---|---|
| 1 | `setPrivateSession` → `setShortcutBinder` | 269–276 · **8** | **6** | 窗口来源注入的第一对：私有会话来源、键盘 binder | 源码 3（`index.ts` `ipc/keybindings.ts` `window/create.ts`）· 测试 0 · 外部 4 | **0 / 4** | 需先设计端口（0 跨段调用） | 只碰 1 个字段（`sources`），而它与第 2 段是同一个注入面 —— 单独搬没有意义，跟着第 2 段 |
| 2 | `setPrivateSession` → `agentRunChanged` | 269–404 · **136** | **71** | 注入面：会话 / 日志 / 媒体 / 语言 / 权限库 / agent-run 的来源 setter，以及直接读它们的几行 getter（15 个方法） | 源码 5 · 测试 0 · 外部 18 | **8 / 18** | 需先设计端口（1 跨段调用） | 11 个字段，**7 个跨段共用**（`sources` `networkLog` `agentRunSource` `mediaWatchSink` `saver` `permissionStore` `uiLanguage`）⇒ 抽走要一次性把 7 个读取方改到一个 port 上 |
| 3 | `constructor` → `createTab` | 406–842 · **437** | **337** | 构造 + agent 覆盖层 / 光标 / 图标 + `restore` + `adoptGroups` + `createTab`（14 个方法） | 源码 13（`index.ts`、6 个 `ipc/*`、4 个 `extensions`/`import`/`window`、2 个 renderer）· 测试 5 · 外部 27 | **29 / 27** | 需先设计端口（13 跨段调用） | 28 个字段（`#165` 现量；原表记 27，跨段数未重测），`tabs` `groups` `activeId` `win` `quickLook` `selectionCard` `pageViews` … —— 构造与建标签几乎摸遍所有字段，这一段不是"一段"，是类的初始化面 |
| 4a | `adoptOpenTab` | 854–879 · **26** | **24** | 页面开的窗口：把 opener 的 contents 收养成一个标签，沿用它的 profile / 组 / owner | 源码 0 · 测试 0 · 外部 0（同文件 1 处调用） | 1 / 0 | **不能搬** | 出向踩 `createTab` 与 `TabRecord` —— 这是**类型边界**，不是端口问题 |
| 4b | `reviveSuspended` | 880–885 · **6** | **6** | 把一个睡着的标签叫醒：读 `suspendedUrl`、清空它、`loadURL` 回那一页 | 源码 0 · 测试 0 · 外部 0（同文件 1 处调用） | 1 / 0 | **不能搬** | 同上：要 `TabRecord.view.webContents`，搬走等于给一个私有类型开口子 |
| 4c | `applyWakeBudget` | 894–896 · **3** | **3** | 一行 hand-off：把这一窗的标签与钉住列表交给 `tab-wake` 的 `wakeForTab` | 源码 0 · 测试 1（`agent-wake-wiring.test.ts`）· 外部 0（同文件 2 处调用） | 2 / 0 | **不能搬（已知约束）** | 它的 body 被 `tests/agent-wake-wiring.test.ts:110-116` 钉住：110 取体 · 111 `codeOnly(...).includes('wakeForTab(')` · 112-115 `assert.deepEqual(effectiveLines(handOff), [...])` · 115 失败文案。**动它必须把断言一起搬，且不许简化成 `includes`**（`return [] // return wakeForTab(...)` 能把文本留在窗口里而不调用） |
| 4d | `sleepCandidates` | 905–907 · **3** | **3** | 一行 hand-off：`sleepCandidatesOf(records, activeId, pinnedUrls)` | 源码 1（`ipc/sleep.ts:44`）· 测试 1（`tests/tab-sleep-view.test.ts`，6 条）· 外部 **1** | 0 / 1 | **已搬**（`c929ea4` → `src/main/tab-sleep-view.ts`） | 映射 27 行搬走、类里留一行委托，**文件外调用点一个字不改**。`pinnedUrls` 从每个 tab 读一次变成每次调用读一次（有意，一次快照）。**买到的**：27 行逻辑脱离 Electron 可测 + 一份后面能照抄的端口形状。**没买到的**：类的对外方法一个没少，**接口面积一点没窄** —— 而接口面积才是这份文件真正的问题（56 行的一段散在 14 个文件里） |
| 5 | `sleepTab` → `selectionAction` | 915–939 · **25** | **13** | 取词入口与选中动作：`sleepTab` / `installSelectionBar` / `selectionAction`（3 个方法）。卡片三件套已随 `#161` 搬到 `selection-surface.ts`，这一行只剩取词那一段 | 源码 2（`ipc/selection-events.ts` `ipc/sleep.ts`）· 测试 0 · 外部 2 | 1 / 2 | 需先设计端口（0 跨段调用；仍要端口，因为文件外有 2 处调用） | 2 个字段。原表记的"8 个字段、7 个跨段"混进了已搬走的卡片三件套的字段（`selectionCard` `selectionCardAnchor` `selectionCardParentId`），现在这一段只剩取词入口那点状态 |
| 6 | `capturePage` → `tabIdOfProcess` | 962–1047 · **86** | **49** | tab 查找与分组基础件：`capturePage` / `tabIdOfWebContents` / `assignGroup` / 可见性 / 视口 / 进程 id（9 个方法） | 源码 **14** · 测试 1（`tab-lookup.test.ts`）· 外部 **26** | **2 / 26** | 需先设计端口（3 跨段调用） | 只碰 2 个字段（`tabs` `groups`），但文件外 26 处、14 个文件在调 —— 字段少不等于便宜，**入向才是它的成本** |
| 7 | `activate` → `refreshLinkMode` | 1049–1203 · **155** | **112** | 激活与 Quick Look：`activate` / `pageAreaFor` / `openQuickLook` / 链接状态（6 个方法） | 源码 14（含 6 个 renderer）· 测试 2 · 外部 9 | 9 / 9 | 需先设计端口（17 跨段调用） | 12 个字段**全部**跨段共用（`activeId` `contentBounds` `quickLook` `quickLookParentId` `splitId` `pageHidden` …）⇒ 这一段没有自己的状态 |
| 8 | `discardQuickLook` → `applyReconciled` | 1205–1673 · **469** | **350** | 关闭 / 分组 / 排序 + 标签归属（32 个方法） | 源码 26 · 测试 3 · 外部 **101** | 19 / **101** | 需先设计端口（28 跨段调用） | 18 个字段，16 个跨段（`tabs` `groups` `liveOwners` `closedStack` `hangState` …）—— 全仓调用点最多的那一段 |
| 9 | `applyPresence` → `readTab` | 1707–2076 · **370** | **224** | 剩下的导航 / shell 页 / `readTab`，加上 5 个一行委托（presence、settle、hang、刷新输入、空闲挂起）（26 个方法） | 源码 26（含 8 个 renderer）· 测试 8 · 外部 53 | 12 / 53 | A 组（7 方法 / 91 logic）已由 `#178` 搬到 `tab-presence.ts`；剩下的导航与 `readTab` 是否该留，等 `#178` 的兑现率回来再判 | 委托只碰 `store`；剩下的导航仍跨 8 个字段（`tabs` `win` `contentBounds` `splitId` …） |
| 11 | `confirmAction` → `splitTabId` | 2078–2567 · **490** | **354** | 权限卡与确认动作 + 窗口生命周期（`close` `sessionState` `bindTab`）+ 分屏（11 个方法） | 源码 30 · 测试 11 · 外部 49 | 6 / 49 | 需先设计端口（30 跨段调用） | 29 个字段，18 个跨段（`permissions` `activeCards` `permissionTimers` `win` `tabs` …）—— 权限三张表是这一段自己的，但 `close`/`bindTab` 把窗口与标签都拉了进来 |
| 12 | `setPageHidden` → `saveNow` | 2577–2716 · **140** | **101** | 布局 / 缩放 / `info` / 会话保存（10 个方法） | 源码 4（`ipc/layout.ts` `ipc/page.ts` `ipc/zoom.ts` `App.tsx`）· 测试 0 · 外部 4 | **63** / 4 | 需先设计端口（4 跨段调用） | 15 个字段，13 个跨段。**文件内入向 63 是全表最高** —— 这一段不属于"谁"，它是"谁都在调"的尾段（`publish` `scheduleSave` `saveNow` `info`） |

> 第 10 行（`openAgentTab` → `closeAgentTab`）已由 `#170` 整段搬走 → `src/main/agent-tabs.ts`（159 raw / 98 logic），所以它不再是表里的一行；`#166` 之后这段是 82 raw / 65 logic，端口十个能力 / 三个参数。
合计：14 行（11 段，第 4 段拆成 `4a–4d`；第 10 行已搬走）**1,653** 逻辑行（其中第 1 段 6 行与第 2 段重叠，按并集是 1,647）；文件 **1,877**（`#178` 之后）。两者之差 **230** = 段外部分 **230**，其中 prologue 1–268 **168** · 尾段 2717–2792 **38** · 段间空隙 940–961 **15** 与 1674–1706 **9**（其余空隙的 logic 全为 0；逐段区间见上表）。

## 2. 每格的数怎么来的

```text
② raw 行数    区间右闭 − 左闭 + 1。行号是 `--anchors` 按方法名解析出来的，不是硬编码的
③ 逻辑行      arch-gates 的 logicLines，对"前缀 + 区间"调两次相减：
              区间起点如果落在块注释或模板字符串里，状态由前缀带进来，不会从半截开始数
④ 一句话      读那一段的方法名与注释后写的判断（判）
⑤ 谁在用      `.name(` 的**文件级**命中，源码 / 测试 / 脚本分栏。这是**上界**：
              `capturePage` `close` `reload` `restore` `info` `activate` 这些名字与 Electron、DOM、别的类同名，
              命中里有一部分不是这一段的调用（例：`record.view.webContents.capturePage(` 是 Electron 的）。
              所以 ⑤ 只给文件名单，不给"精确调用数"；精确数要走类型信息，超出这张卡
⑥ 入向        文件内 = 同一文件、段外的 `.name(` 数；文件外 = 段外文件的 `.name(` 数（两者都由生成器印）
⑦ 可搬性      生成器的判据（跨段调用 / 公开调用点 / 外部依赖的阈值），不是我改的口径
⑧ 共享字段    这一段里出现的 `this.<名字>`（后面紧跟 `(` 的是方法调用，不算字段），
              再取"也被别的段碰到"的那些。它回答的是"搬走时有多少状态要跟着过 port"
```

复算（在仓库根，`99c313b`；`#170` 之后从 12 对减到 11 对——`openAgentTab..closeAgentTab` 这对整段搬走了）：

```bash
node scripts/segments.mjs src/main/browser-manager.ts \
  --anchors setPrivateSession..setShortcutBinder,setPrivateSession..agentRunChanged,constructor..createTab,adoptOpenTab..sleepCandidates,sleepTab..selectionAction,capturePage..tabIdOfProcess,activate..refreshLinkMode,discardQuickLook..applyReconciled,applyPresence..readTab,confirmAction..splitTabId,setPageHidden..saveNow
```

逻辑行那一步的脚本是临时的（`C:/tmp/bm133.mjs`，不在仓里）：它从 `scripts/arch-gates.mjs` 里取出 `logicLines`
的函数体执行；交叉校验用闸每次运行都会印的那个数（`src/main/index.ts`，现为 1,395）—— 对不上就退出，不印表。

## 3. 如果要挑第一刀：按成本排，不按大小排

```text
段              跨段调用  共享字段  文件外调用点  逻辑行
854-907             1        2†         1          36   ← 已落地（拆成 4a-4d，只有 sleepCandidates 搬得动；见上表）
269-276             0        1          4           6   （与 271-406 是同一个注入面，不能单独搬）
915-939             0        2†         2          13   （`#161` 之后只剩取词入口：原表 1008-1155 的 3 / 7 / 9 / 107 已作废）
962-1047            3        2         29          49   ← 字段最少，但入向最散（`#176` 后这 6 个查找口已是 store 的读面）
2078-2567          10        5         51         354   （自带状态最多的一段）
2577-2716           4       13          4         101   （文件内入向 63：尾段）
—— agent 标签三件套已于 `#170` 搬走（`agent-tabs.ts`）：端口方法 10 · 端口对象参数 1 · 构造参数 1，净减 38 raw / 24 logic
```

† 这两格的「字段」填的是生成器的 state fields 总数（854-907 = 2 · 915-939 = 2）；其余四行沿用原表的「跨段共享」口径（2078-2567 = 5 · 2577-2716 = 13）。两种口径都写出来，别把 2 和 5 当成同一个量来比。

读数只说到这里：`854-907`（原 945-998）曾是唯一一段"跨段调用 1、共享字段 2、文件外 1"都在个位数的段（已落地，见 4a-4d），
而它要的规则（`tab-wake.ts`）已经在 `#95` 搬出去了 —— 它现在只是"适配"。
**分几刀、先切哪一刀由 PM 定**；这张表的作用是让"先切哪一段"成为一个有四个数的决定，而不是一个印象。

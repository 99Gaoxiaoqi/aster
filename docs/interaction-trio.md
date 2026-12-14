# 交互三件套 observe / act / expect —— 设计稿（v4 定稿：A1–A5 ＋ writes 维度）

> 卡：#aster-dev:#64 · 作者：@Susan · 状态：**待最终放行，不含实现**
> 2026-12-11 · 树 `D:/work/aster` @ 65832ff（未改任何代码）· 依赖卡 #63（网络采集）

---

## 0. 参照：权威契约在运行中的 MCP，不在源码

`D:/work/kaze-043-src` 的 `package.json` 是 **0.43.0**；浏览器自动化不在应用源码里，它是 Kaze 内置的 BrowserMCP，独立包 `agent-browser@0.27.0`，随 Kaze **0.45.0** 发布。

`docs_get --name api-reference` 复现的签名与结果字段：

```ts
Tab.observe(opts?: ObserveOptions): Promise<ObserveResult>
Tab.act(opts: ActOptions): Promise<ActionOutcome>
Tab.expect(what: Expectation, opts?: { timeoutMs?: number }): Promise<CheckResult>

ActionOutcome: effect? settled?:false pendingRequests? delivery! controlState!
               navigated? url? title? timedOut? ref? field? filled? verified? actual?
               checked? changed? selected? files? openedTabs? download? method? tabId
```

`api-use` 对四态的原文定义：`navigated` 新文档或 URL；`changed` DOM/表单值/滚动位置变了；`none` 输入到达而页面毫无反应（**不要重复同一动作**）；`unknown` 之后读不到页面；`settled:false` + `pendingRequests` 表示页面还在加载。

凡与契约不同处标 `【我们不同】` 并给理由；§9 有一张全字段对照表。

---

## 1. observe

### 1.1 形状（对齐契约）

```ts
observe(tabId, { format?: 'aria'|'dom', viewport?: boolean, target?, limit?, start?, includeFrames? })
=> { tabId, url, title, scope, complete?, next?, state?, dom?, frames?, warnings[], changed? }
```

`complete` 只描述**输出分页**，不描述页面覆盖——判据 C5 钉这一条。

### 1.2 来源：DOM 枚举 + 自算可访问名

```
aria 格式  [r12] button "提交订单" (disabled)
           名字：aria-label > aria-labelledby > <label for> > 包裹 <label> > title > 自身文本(截 120) > placeholder
dom 格式   + type/name/id/value/checked/selected/disabled/class 摘要，以及契约点名的特殊状态：
           [empty class="salary"]（存在但无值）· [current=page]（aria-current）
           [selected? class="cur"]（按类名推断的选中，`?` 表示待确认，不许当事实）
```

不用 `Accessibility.getFullAXTree`：它没有稳定的元素引用，act 还得靠坐标/XPath 找回目标。

### 1.3 ref：不写进页面 DOM（按附加裁决）

```
形状    "r12" —— 不透明、短、不含页面内容
存放    isolated world 会话映射 Map<ref, { weak: WeakRef<Element>, generation, framePath }>
        【我们不同】原稿的 data-aster-ref 作废：页面脚本可读 ⇒ 可被指纹识别、会与页面属性撞名
失效    ① 导航 ⇒ 整个 generation 作废（契约里叫 stale_ref）
        ② 元素被移除 ⇒ "r12 已经不在页面上了"
        ③ 元素被替换 ⇒ **不自动改指**（契约："Never substitute a similarly named element automatically"）
        ④ generation 不符 ⇒ "这个引用来自上一版本，请重新 observe"
```

### 1.4 体量与分页

```
aria 单页 80 行（视口优先）· dom limit 默认 20、可到 200 · 单次返回 ≤ 12 000 字符
超出给 next/truncated；300 行 × 2–4 控件的表格页必须用 target 收窄
```

### 1.5 第一期砍掉 frames 与 shadow root

```
Kaze 做了    frames[] + ref 自动路由；**closed shadow root 里的控件也可寻址**
我们不做     两者第二期
做不了       支付网关 iframe · Monaco/CodeMirror 这类 shadow 编辑器 · 部分封装组件
必须上报     warnings: "本页有 3 个 iframe、2 个 shadow root，其中控件本期不可寻址"
留缝         nodes[].frame/.shadow 先留空；ref 扩展 "f0:r3"
```

### 1.6 私密标签：三个工具一律不可达，且说"不可达"（A4）

```
复用    src/main/tool-tab-guard.ts（PrivateTabRefusal）+ src/main/tool-tab-access.ts 的 TOOL_TAB_ACCESS 表
       tests/private-tab-guard.test.ts 的静态闸会要求"每个 case 都有一行"，漏行即红
文案    "那个标签是隐私标签页，agent 不能操作它。"（既有文案，不改）
要求    **不许返回空清单**：observe 对私密标签抛拒绝（refusal），不返回 { nodes: [], warnings: [] }
        理由：空列表与不可达不可区分，是 #55 那一族
act/expect 同规则：私密标签在解析阶段就被拒，动作不发生
```

---

## 2. act

### 2.1 五个动作

```
click { target, method?: 'dom' }   fill { target, value }   type { target, text }
press { target?, key }             scroll { target?, dy }
select 并入 fill（指到 <select> 时按 option 文本或 value 匹配）
```

### 2.2 结果判据

```
effect            navigated / changed / none / unknown（定义照契约）
settled           只在没 settle 时出现且为 false；配 pendingRequests 用 expect 等
pendingRequests   **来源：#63 的 CDP 采集**（A2），不新注册 webRequest listener
                  口径写明：只计主文档 + XHR/fetch，**不含图片/字体**
delivery          applied / received / dispatched
controlState      verified / unverified + actual（输入被格式化/拒收时不许静默覆盖）
network?          事后可见（见 §3.4），带 { available, afterSequence, cursor, entries[] | unavailableReason }
```

**判定窗口**

```
settleMs 默认 1000（对齐契约），可传；上限 3000
窗口内：网络空闲 + DOM 静默连续 300 ms ⇒ 提前返回；到点未静默 ⇒ settled:false
**300 / 1000 / 3000 三个数都未经测量**；实现后由 Test 在列表页/详情页/表单提交三类各量 10 次调
```

`none` 的返回必须带可执行提示（"控件没反应：检查禁用/遮挡/目标，别重复同一动作"）。

### 2.3 每个工具都带超时（A3）

```
observe   10 s
act       15 s
expect    默认 5 s，可传 timeoutMs，上限 30 s
超时返回  { timedOut: true, effect: 'unknown', detail: '这次没结论，换个法子（重新观察/缩小范围/问人）' }
不许      把整轮挂死；现状 agent-host 一个工具超时都没有，act 挂在页面上会让 stop 都按不动
实现      主进程侧 Promise.race + AbortSignal；page 侧脚本不可取消，所以超时只保证**我们不再等**
```

### 2.4 expect（对齐契约）

```
expect(what, { timeoutMs }) => CheckResult{ met, actual?, ... }
what: { target } | { target, value|checked|selected|enabled } | { target, text } | { text } | { url } | { title }
失败带 actual；ambiguous / stale ⇒ 先重新 observe，不许原样重试
```

---

## 3. 与 confirm_action 的关系

### 3.1 副作用判据

```
会    提交表单 · 发送/发布/评论 · 付款 · 删除 · 上传 · 落到磁盘的下载
不会  翻页 · 展开/折叠 · 切 tab/筛选 · 聚焦 · 滚动 · 只填不交
```

### 3.2 三段结构（不拦非 GET）

```
① 必拦（事前，四类可判定）
   a. click/Enter 落在 <form> 内的元素   b. form 内的 button / input[type=submit|image]
   c. 链接带 download                  d. <input type=file> 被触发
   命中且无令牌 ⇒ 拒绝，**动作不派发**

② 兜底三个真信号：submit 事件（页面 capture）· will-download · select-file
   事后发现且无令牌 ⇒ 阻断并明说"这次点击已经发生，但提交被拦下了；要重试必须先 confirm_action"

③ 缺口明写：form 外按钮 + SPA fetch POST 拦不住
   缓解 = 事后可见（§3.4），不是弹卡；第二期用 CDP Fetch.enable 做事前暂停
```

为什么不拦非 GET（留档）：埋点/分析 POST 与业务提交在请求层不可区分；噪声会让用户**关掉**确认卡，那时所有保护一起失效。

### 3.3 令牌与 fail-closed

```
签发   confirm_action 允许后：{ token, tabId, kinds[], summaryHash, expiresAt(120 s) }
校验   agent 侧判断要不要带 + 主进程 act 处理器验证；缺失/过期/不符 ⇒ 拒绝，动作不发生
绑定   tabId + 动作种类 + summary 哈希（防"批了 A 去干 B"）；单次使用
```

### 3.4 事后可见：失败要响（A5）

```
数据源   #63 的网络采集层（CDP），与契约里 Tab.network.read 同源
可用时   act 返回 network: { available: true, afterSequence, entries:[{method,url,status?,startedAt}] }
         只列**动作之后 300 ms 内**出现的非 GET 请求
不可用时 network: { available: false, reason } + 一句人话"我看不到这次动作发了什么"
**不许静默给空列表**：空列表 = "确实没发请求"，与"我没在看"必须不同形（#55 那一族）
```

### 3.5 密码框：独立一条

```
默认拒绝 type=password 的 fill/type
唯一例外：用户本轮明确给过这个值（act 带 fromUserMessage:true 且主进程能在最近一条用户消息里逐字找到）
```

### 3.6 作用域：act 只作用于 **agent 自己的标签**（A1）—— 并且这一维必须先补进表里

```
准入    record.agent === true（等价地 ownsTab(caller, id)）
拒绝    任何用户标签，**包括当前 active 的那个**
文案    "我只能在自己的标签里操作；要我开一个自己的标签去做吗"
理由    误点用户正在用的页面代价不对称（可能已提交、不可撤销）；我们已有完整的 agent 标签所有权
现状注  browser-manager.ts:1838 的 accessibleToAgent = record.agent || id === activeId —— observe/read 需要它，
        但 **act 不能沿用这条更宽的口径**
第二期  接管用户标签需要 Kaze 那套 driving/waiting 在场状态机，不进这一轮
```

**只写规则不够：`ToolTabAccess` 的词汇里没有这一维**（`none` / `byArg(required)` / `byDefault`），
所以按现有表把 act 登记成 `byArg, required:false`，C24 的集合比对照样通过——**规则根本没实现**。
这是"看起来接了线、其实没接"的典型形状，所以补三处：

```
① tool-tab-access.ts      加一维 `writes: boolean`
                          选 writes 而不是 agentOnly："只读的写操作"不存在，而"写操作"天然更严，
                          将来新增写类工具（download_video 之类）能直接复用这一维
② tool-tab-guard.ts       在 accessibleToCaller 那道闸（:106）之后加一条分支：
                          access.writes ⇒ 必须 browser.ownsTab(caller, target.id)，否则 AccessRefusal
                          —— 顺序很重要：先"在不在作用域"、再"能不能写"，两条拒绝的文案不同
③ TabTargetBrowser 接口     加 ownsTab(caller, id): boolean
                          browser-manager.ts:1865 已有同名方法（return this.tabs.get(id)?.owner === caller），不用新写
```

act / type / click 这类写工具登记为 `{touchesTab:'byArg', required:true, writes:true, ...}`；
observe / read_tab 保持 `writes:false`。

> 附带一条既有约束：`tests/private-tab-guard.test.ts` 里还断言 `executeBrowserMethod` 的源码
> **不许出现 `args.tabId` / `getTab(` / `activeId`**——目标只能来自 guard 解析后的返回值。
> 所以三个 case 里一行"该作用于哪个标签"的判断都不许写。

---

## 4. 风险清单

```
R1 误点相邻元素   ref 失效后不复用；act 前重解析并核对可访问名（名字变了 ⇒ 拒绝）
R2 canvas/富文本  容器不是控件 ⇒ 读得到、点不准，warnings 写明
R3 重复提交       同一 (tabId, ref, action, value) 5 s 内第二次 ⇒ 拒绝
R4 密码字段       见 §3.5
R5 跨 frame       见 §3.7②
R6 动画未结束     网络空闲 + DOM 静默为准；持续动画 ⇒ settled:false / unknown
R7 原生确认框     只记录，不自动应答
R8 点击引发下载   ①c 提前拦；漏了由 will-download 兜住
R9 令牌复用       单次 + tabId + summaryHash
R10 用户标签       act 一律拒绝（§3.6），observe/read 仍按 accessibleToAgent
R11 指纹面         不写 DOM 属性、不加全局变量名（§1.3）
R12 挂死           observe/act/expect 各自超时（§2.3），stop 必须仍然可用
R13 采集不可用     fail-loud（§3.4 A5），不给空列表
```

### 3.7 拦不住的情况（编号沿用）

```
① 原生 dialog：只记录并上报，不自动应答
② 跨 frame 提交：iframe 不在本期范围，既拦不住也看不见 ⇒ 结果只能是 unknown
③ 已发出的请求被撤回：服务端已处理的撤回无效 ⇒ 界面写"可能已经提交"，不许写"已阻止"
```

---

## 5. 判据清单（每条写"改哪一行变红"）

> **注入点是设计意图，不是已核事实。** 每条接进门时先核"现在靠什么成立"——C1–C4 已核并改成实际注入点，C5 起同办；找不到那一行就说明判据要重写，不要写一条永远绿的检查。

> **入口层 = 该判据的断言第一次被触发时所在的函数**：页面脚本（`observe-script.ts` 里那条被注入的脚本）· Interaction（`session.ts` 的 `observe`/`act`）· 模块（被直接调用的模块函数，如 `effect.ts` 的 `judgeEffect`、`approval.ts` 的 `Approvals`）· 静态扫描（测试自己读源码，不执行被测函数）。**`—` = 未核，不是“没有入口”。**

| # | 判据 | 注入点 | 入口层 |
|---|---|---|---|
| C1 | 不可见元素不进清单，且以 warnings 计数上报 | 删可见性过滤 ⇒ 折叠区元素出现、warnings 变 0 | 页面脚本 |
| C2 | label 包 input 只留 input | 把 `label` 加进 INTERACTIVE ⇒ 同一控件两条（名字相同、两个 ref） | 页面脚本 |
| C3 | 导航后旧 ref 失效并报"页面已经换了" | 去掉 `actScript` 的 generation 闸 ⇒ 预检仍拒、但 act 自己会把旧 ref 点到新元素上（refusals 2→1、click-through 0→1） | 页面脚本 |
| C4 | 元素被移除后 ref 失效（不自动改指） | 去掉 `actScript` 的 `isConnected` 闸 ⇒ 三道拒绝变两道、被移除的控件仍被派发（clicks 0→1）；今天没有 WeakRef，答案也不是 `none` | 页面脚本 |
| C5 | `complete` 只描述分页：截断时 false 且 next 可续 | complete 写死 true ⇒ "还有"变成"就这些" | Interaction |
| C6 | iframe / shadow root 计数上报 | 删 §1.5 检测 ⇒ 提示消失 | — |
| C7 | **ref 不出现在页面 DOM** | 改回 `setAttribute('data-aster-ref')` ⇒ 页面 querySelector 能查到 ⇒ 红 | — |
| C8 | `none` 与 `changed` 分开 | 判定窗口去掉 DOM 静默 ⇒ 无副作用点击返回 changed | 模块 |
| C9 | 持续动画/在飞请求 ⇒ settled:false + pendingRequests>0 | 删"到点未静默"分支 ⇒ 变 none | 模块 |
| C10 | `pendingRequests` 计入 XHR/fetch，不含图片（口径写明） | 改成只统计 mainFrame ⇒ fetch 后恒 0；改成统计图片 ⇒ 有个图片挂着就永远不 settle | 模块 |
| C11 | 提交控件无令牌 ⇒ 被拒且**没有请求发出** | 删 §3.2① ⇒ 未授权提交真的发出 | — |
| C12 | form 外 SPA 提交：拦不住但 act 列出该 POST | 删 §3.4 ⇒ 结果里没有那行 POST | 模块 |
| C13 | 令牌绑 tabId | 去掉 tabId 比对 ⇒ 跨标签通过 | 模块 |
| C14 | 令牌单次 | 去掉"用掉即作废" ⇒ 第二次通过 | 模块 |
| C15 | 密码框 fill 默认拒绝（负控） | 去掉拒绝分支 ⇒ 密码被写入 | Interaction |
| C16 | 密码值来自用户消息时放行（正控） | 逐字查找改恒 false ⇒ 正控失败 | — |
| C17 | 5 s 内同参数第二次 ⇒ 拒绝 | 删 R3 ⇒ 两次都执行 | 模块 |
| C18 | `controlState:'unverified'` 时返回 actual，不覆盖 | 回读断言恒 verified ⇒ 被格式化掉的输入报成功 | Interaction |
| C19 | **act 对任何用户标签都拒绝（含 active）** | 把准入从 `record.agent` 改回 `accessibleToAgent` ⇒ 对 active 用户标签成功（A1） | — |
| C20 | 原生 dialog 只记录不自答 | 让 dialog 自动 dismiss ⇒ 记录计数变 0 | — |
| C21 | **#63 采集未挂上时 fail-loud** | 把 `network.available` 恒 true、entries 恒 [] ⇒ "我没在看"被读成"没发请求"（A5） | — |
| C22 | **每个工具都超时返回，且 stop 仍可用** | 去掉 act 的超时 ⇒ 挂起页面上工具不返回、stop 无效（A3） | Interaction |
| C23 | 私密标签返回"不可达"而非空清单 | 让 observe 对私密标签返回 `{nodes:[]}` ⇒ 与"页面没元素"不可区分（A4） | — |
| C24 | 新工具在 TOOL_TAB_ACCESS 里必须有行 | 删掉 observe/act/expect 的行 ⇒ `tests/private-tab-guard.test.ts:241` 的集合比对直接红 | — |
| C26 | **`writes` 这一维必须真的挡住写操作**：act 在用户 active 标签上成功 ⇒ 红 | 把 act 行里的 `writes:true` 删掉 ⇒ 它退化成 `byArg,required:false`，集合比对（C24）仍然通过，而 act 点到了用户的标签（A1 的第二半） | — |
| C25 | **不许新注册 webRequest listener** | 加一行 `target.webRequest.onCompleted(...)` ⇒ 广告拦截的 `forget` 不再被调用 ⇒ 既有行为红（A2，`src/main/index.ts:1870-1873` 的注释就是依据） | 静态扫描 |

C19 与 C26 是两件事：C19 钉"准入判断用的是 `record.agent` 而不是 `accessibleToAgent`"，
C26 钉"**表里根本没有这一维时，前者写得再对也没有闸**"。两条都必须在。

**重叠要说准：C19 的注入在整套口径下红 5 条 / 3 个文件**（`approval-67` 两条 · `private-tab-guard` 一条 ·
`tool-tab-own-decision` 的 C19 自己 · `tool-tab-writes-row` 的 C26），不是 3 条 / 2 个文件。
反方向是干净的：C26 的注入（`writes: false`）**不动 C19 那条测试**
（它仍会红 `private-tab-guard` 的 "a public target remains usable"，所以准确说法是"不动 C19"，不是"只红它自己"）。

```
凡是"这条注入会红几条"，只有整套口径算数：`inject-check --only Cn` 的 fail=1 只回答"它自己那条会不会红"，
重叠的另一半永远在别的文件里。单文件口径量出来的重叠，方向总是比真值更干净。
```

实测（2026-12-14，`62c3e98`，验数台）：整套 5 fail / 3 文件 · 单文件 fail=1。

C15/C16 成对：只有负控时，"正确拒绝"与"一律拒绝"不可区分。

---

## 6. 本轮不做

```
frames / shadow root（第二期）· 拖拽 / 悬停 / 右键 / 多选 select
canvas / 富文本精确点击 · 原生 dialog 自动应答 · 多条件复合 expect · 跨标签批量动作
接管用户标签（§3.6 第二期）· CDP Fetch.enable 事前暂停（§3.2 第二期）
```

---

## 7. 落点

```
新模块   src/main/interaction/observe-script.ts   页面侧清单（isolated world，新世界号）
         src/main/interaction/refs.ts             ref ↔ WeakRef<Element>（不落 DOM）
         src/main/interaction/effect.ts           四态判定；pendingRequests **只读 #63 的采集**
         src/main/interaction/approval.ts         令牌签发/校验
         src/main/interaction/timeout.ts          三个工具的统一超时包装（AbortSignal + Promise.race）
改注册点 src/agent/index.ts:219 工具表加三条
         src/main/agent-host.ts:440 executeBrowserMethod（现为 451 的 switch）加三个 case
         src/main/tool-tab-access.ts 加三行 **+ 新的 `writes` 维度**
         src/main/tool-tab-guard.ts:106 之后加 `writes ⇒ ownsTab` 分支
         `TabTargetBrowser` 接口（**按接口名找：`rg "export interface TabTargetBrowser" src/main/tool-tab-guard.ts`**；
         2026-12-11 实测在 :53，此前的 :63 是 `accessibleToCaller` 的注释行，会随代码漂移）加 `ownsTab(caller,id)`
         src/main/browser-manager.ts:1865 `ownsTab` 已存在，只接进接口（不新写实现）
         src/main/browser-router.ts:52 的 `AgentBrowser` 接口也加 `ownsTab(caller,id)` ——
         实现早在 :168（`this.find(id)?.ownsTab(...) ?? false`，已提交，HEAD 9843362 的 blob 064c1233 里有）；
         缺的只是“接口承认它有”。不补这一行，谁删掉实现都不会有编译错误。
         **注意：不要再去 Router 里“加一个方法”——那是重复成员，tsc 立刻错**（2026-12-11 已拦下一次）
签发点   src/main/browser-manager.ts:2894 confirmAction 成功后签发令牌
依赖     #63 的网络采集层（§3.4 与 §2.2 的 pendingRequests 都读它）
```

---

## 8. 待你最后一句

```
§6 的"不做"清单、§2.3 的三档超时、§3.6 的 act 只限 agent 标签 —— 这三处是我按 A1–A5 推的落地形状，
若与你的意图有偏差，改这三处就够，其余不用动。
```

---

## 9. 契约字段对照（12 行）

| 契约 | 我们第一期 | 理由 |
|---|---|---|
| observe: state/dom/next/complete/warnings | 全要（frames 除外） | frames 第二期 |
| format:'aria'/'dom' | 同 | dom 给实时值与 `[empty]/[current]/[selected?]` |
| refs 自动路由到 frame | 不做 | 没有 frames |
| closed shadow root 可寻址 | 不做 | 第二期 |
| act: effect 四态 | 同 | 核心 |
| act: settled?:false + pendingRequests | 同（硬要求），来源改 #63 CDP | A2：不能再注册 webRequest listener |
| act: delivery / controlState | 同 | unverified 是"输入被改写"的唯一出口 |
| act: method:'dom' | 同 | 真实点击没送达时的显式退路 |
| settleMs 默认 1000 | 同 | 数值仍未经测量 |
| 非 GET 请求拦截 | 不拦，只事后列出 | D3：噪声会让用户关掉确认卡 |
| CDP Fetch.enable 事前暂停 | 第二期 | 成本与风险 |
| observe/act 的作用域 | **act 只限 agent 自开标签** | A1：误点用户页面代价不对称 |

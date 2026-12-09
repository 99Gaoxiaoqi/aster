# Agent 标签工具的目标解析（#42）

agent 的工具入口只有一处解析目标：`src/main/tool-tab-guard.ts` 的 `resolveToolTarget()`。它读
`src/main/tool-tab-access.ts` 的 `TOOL_TAB_ACCESS` 表，不再让每个 `case` 自己读 `args.tabId`，也不在
分支里二次调用 `getTab()` 或读 `activeId`。静态闸拿同一张表比对 `executeBrowserMethod` 的 case 集合。

## 顺序

```
解析 → 无目标拒绝 → accessibleToAgent → private → owner（#41）
```

- `byArg`：有 `tabId` 参数；缺省时走 `activeId`，显式 id 不存在则把 id 交给原操作报“no such tab”。
- `byDefault`：没有 `tabId` 参数，目标就是 `activeId`。
- `urlOnly`：只有 `download_video` / `confirm_action` 在无 active 标签时允许 url-only；`read_tab`
  多带一个 url 字段不会跳过目标规则。
- `none`：不作用于既有标签（`open_tab`）；`list_tabs` 也有一行 `none`，它返回的是已把私密行整行移除的列表，不是展示过滤。
- 无目标文案只说“没有可用的活动标签”，不带任何标签信息。
- `accessibleToAgent` 对缺省解析出来的 active tab 天然成立；真正有判别力的是显式 id——必须是
  agent 自己的标签或 active 标签。它先于 `private`，因为“不在作用面”比“在作用面但内容不给”更靠底层。
- `private` 只挂在 `readsContent` 为 true 的行上：`read_tab` / `screenshot_tab` / `list_media` /
  `download_video` / `media` / `confirm_action`。`navigate_tab` / `close_tab` 不挂 private：它们只能
  作用于 agent 自己的标签，且关闭/导航不交出页面内容；拒绝关闭 agent 自己的私密标签只会留下孤儿。

## 行为变更

```
read_tab / screenshot_tab        无变更：缺省一直是 activeId，不看窗口焦点。
list_media / download_video      行为变更：窗口失焦且不带 tabId 时，过去 frontTabId() 为 null
media                            而静默不发生；现在解析到 activeId（仍受 private / accessible 判定）。
                                 没有 activeId 且没有 url 时，改为明确的无目标拒绝。
confirm_action                   行为变更：显式 tabId 现在也进同一守卫；不带 tabId 时仍按 activeId。
                                 没有 activeId 但有调用方给出的 url 时保留 url-only 确认路径（不是私密页面的内容）。
navigate_tab / close_tab         解析统一到 activeId/显式 id；private 不拦，仍由 agent 标签规则限制。
```

`frontTabId()` 没有被全局替换：它继续表示“用户此刻真正在前台看什么”，供快捷键、粘贴、录制
一类用户动作使用；只有 agent 工具的缺省解析改走 `activeId`。`BrowserRouter` 的 media 方法仍保留
自己的缺省签名给其他调用方，但 agent 入口现在总是把解析后的 id 显式传进去。

## 证据

`tests/private-tab-guard.test.ts`（8 条）覆盖：

- 每个 `readsContent` 的 `byArg` 分支：显式私密 id 被拒；
- 隐式缺省落到 active 私密标签也被拒；
- 显式其他会话标签在 private 之前被 `AccessRefusal` 拒绝；
- `navigate_tab` / `close_tab` 对显式私密 id 仍交回原操作（不挂 private）；
- 无 active tab 的 tab 工具明确拒绝，`confirm_action` 的 url-only 路径保留；
- `executeBrowserMethod` 的 case 集合 == 表；分支体不再出现 `args.tabId` / `getTab(` / `activeId`；
- 守卫在 presence/activity 之前，用户侧拒绝步骤不含 tabId/url/title。

变异：删掉 `list_media` 行 ⇒ 结构闸和拒绝测试红；删掉 `accessibleToAgent` 调用 ⇒ 其他会话
测试红；删掉 `runBrowserMethod` 的预解析调用 ⇒ 顺序测试红；在 presence 旁临时加回 `activeId`
⇒ 顺序/唯一来源测试红。

## 真窗口读数（诊断构建只加临时启动块）

在隔离 profile 的 regular window 里创建一个 `private: true`、active 的标签，然后从真实 router
读同一支 `resolveToolTarget`：

```
l42-real resolve refused list_media      那个标签是隐私标签页，agent 不能操作它。
l42-real resolve refused confirm_action  那个标签是隐私标签页，agent 不能操作它。
l42-real resolve allowed navigate_tab    2
l42-real resolve allowed close_tab       2
l42-real op navigate refused            navigate_tab can only move an Aster agent tab.
l42-real op close refused               The agent may close only tabs that it opened.
```

前两条在确认框/媒体列表产生前就被拒；`navigate`/`close` 不挂 private，但仍被原有的 agent-only
规则拒绝（不是“全放行”）。四条拒绝文案都没有标题、URL 或媒体名。探针的 Chromium 加载 stderr
不属于这四条文案。

## 归属（#41）

`TabRecord.owner` 是**当前**谁能访问的归属，会随 takeover/hand-back 改变；`openedBy` 才是不变的来路。
用户创建/老数据/缺省 owner 一律 `user`；内置会话写自己的 `chat.id`，没有 chat 时用进程唯一的 `agent:<pid>`
（不是共享的 `agent`）；`external:` caller 只有持有服务端会话 grant 时才进入 `accessFor`，没有 grant 仍一律拒绝。

```
内置会话 → 自己的 agent 标签           允许
内置会话 → 用户的 active 标签           允许读，仅当 `openedBy` 为空（用户自己开的；接管是撤回，不是转移）
内置会话 → 别的会话的 agent 标签        拒绝
内置会话 → 用户非 active 标签           拒绝
外部 caller（无 grant）                 一律拒绝
外部 caller（有 session grant）         自己开的标签可读写；用户前台 active 标签只可读
```

`assertOwned` 放在同一个 choke point，顺序是 `accessibleToCaller → private`：
`accessibleToCaller` 负责“自己的标签 / 用户 active / 外部拒绝”，private 负责“即使能到也不交出内容”。
`open_tab` 的每任务上限按 `owner` 计数，调用方传的 `group` 只作为显示名；`decideOpenAgentTab()` 是这条
限额的纯规则，20 个同 owner 标签 ⇒ `owner-limit`，20 个别的 owner ⇒ `ok`。

非目标：per-owner last-target 指针（工具 schema 仍写 “Defaults to the active tab”，本卡不做漂移缺省）；
agent 请求激活（没有工具入口）。闸 4 是“工具面 + `tool-tab-guard.ts` 里不出现 `activate(` /
`activateForOwner` / `setActive` / `activeId =`”，负向注入必须红。

presence 的事件流是“实际发生的操作”，不是“被请求的操作”：目标解析失败不发事件，否则统计尝试次数会把
所有被拒调用算成成功。


## 孤儿归属对账（#49）

`session.json` 是上一个进程写的，`owner` 只是历史值，不能直接当作当前可访问者。启动流程是：

```
restore() → agent.start() → agent.tabOwners() → browser.reconcileOwners(live) → 下一次 session 保存
```

`tabOwners` 从活的 agent 进程回答两件事：当前聊天目录里的**裸聊天 id**列表（`ownerForChat(chat.id)`，与 `browserCall` 写入同词），以及本进程的 `agent:<pid>`。外部 MCP 会话不跨进程，所以启动时的 live 集合没有 `external:`；一个恢复出来的
`external:<旧会话>` 必然已经结束。主进程自己的 fallback `agent:<pid>` 不加入 live 集合，避免把
pid 复用当成“本进程还活着”。

产品历史写入的聊天 owner 就是裸 id，因此旧 `session.json` 天然与 live 集合同词，不需要迁移；`chat:<id>` 不是这里的词表。

owner 词表以 `ownerForChat` / `ownerForAgent`（以及外部会话的 `ownerForExternal`）为准；
`src/main/tab-owner.ts` 是唯一构造处，写入侧和 live 集侧都只调用这些函数。

判定在 `src/main/tab-reconcile.ts`，按整对 `(owner, openedBy)` 看：

```
owner 与 openedBy 都 live（或 openedBy 为空）  保留
openedBy 指向死身份，owner 仍 live              保留 owner，丢掉 openedBy（hand-back 不再可达）
owner 指向死身份                                owner='user'，丢掉 openedBy
```

对账时只在 owner 孤儿时把记录变成真正的用户标签：`agent=false`、`agentOwned=false`，归到 `Workspace`
颜色/组；如果只是 `openedBy` 死了而 owner 仍 live，则保留 owner、清 `agentOwned`，不把活标签误转 user。
`openedBy` 是 hand-back 的唯一来路；`handBackTab()` 现在要求它仍在 `liveOwners` 里，否则拒绝，
不会把死身份重新写成 owner。新开的 agent 标签把当前 owner 加入 live set，避免新对话要等下一轮对账。

运行时 `chatDelete` 成功后也会重新调用同一个 `liveTabOwners()` + `reconcileOwners()`；不必重启。
`liveTabOwners()` 还会并上 `RemoteAccess.liveTabOwners()`，所以删除聊天不会把仍在运行的外部 MCP 会话的 tab 清成 `user`；启动时没有外部会话可并，恢复出来的 `external:` 仍是孤儿。
的标签不会被清零，这正是防止“对账写成无差别清理”的对照格。

`tests/tab-reconcile.test.ts` 用同一份夹具同时读三格：`chat:gone`、`agent:1`、`external:ended`，
再读活 chat / 活 agent / 活 external 三个对照格；另有启动 wiring 断言。变异掉
`void reconcileRestoredTabOwners().catch(...)` 后该测试必须红，负向自证已做。

真窗口补了两格（诊断块跑完已移除，最终构建已重出）：

```
启动三格     chat:gone / agent:1 / external:ended 都 agent=false、agentOwned=false、user=true
运行时删 chat  不重启，原活 chat 的标签立即 agent=false、agentOwned=false、user=true
还回死来路     owner=user + openedBy=chat:gone 启动后被清 openedBy/agentOwned；点还回被拒绝
```

运行时删除走的是 `aster:agent:chatDelete` 的同一 IPC：删除成功后重新问 `tabOwners`，复用
`reconcileOwners`；不是只在启动时扫一次。还回在 `handBackTab()` 里检查 `openedBy` 仍在 live set，
所以即使有旧的 UI 按钮，也不会把死身份重新写成 owner。

## 真窗口归属读数（诊断启动块，临时跑后已移除）

regular window 里创建 `owner=chat:A` / `owner=chat:B` 的 agent 标签，再建一个 active 的用户标签：

```
l41-real A own true
l41-real B other false
l41-real external false
l41-real active user true
l41-real own created chat:A chat:B
```

`owner` 字段实际写入了两个会话；A 读自己的标签成功，B 读 A 的标签被拒。这一格是 #41 当时的读数；#39
之后外部 caller 只有在 live session grant 下才有自己的可及范围，无 grant 仍被拒。探针块不留在产品源码里。


> 合并说明重点（给重启后的用户和下一个读者）：
> 1. agent 标签现在会被保存；旧的“scratch space, not saved”已被 #41 判据反转。
> 2. 用户重启后会看到 agent 标签回来——这是有意行为，不是恢复失败。
> 3. 孤儿窗格今天会留下：#49 负责对账，两种模式都要修——owner 不在已知 chat 列表，或
>    owner 形如 `agent:<旧 pid>` 且不等于本进程身份；两者都转 owner='user' 并丢掉 openedBy。
> 4. `takeOverTab` 是撤回不是转移；用户自己开的 active 标签可读，接管后的 agent 标签不可读。

## 归属变化与重启（#41 复核补）

`owner` 不是只写一次的字段：它是“当前谁能访问”，跟随 `agent`；`openedBy` 是“谁开的”，跟随
`agentOwned`，survives take-over。

```
takeOverTab   owner = 'user'      openedBy 保留
handBackTab   owner = openedBy，仅当 openedBy 仍在 live set；否则拒绝
SessionTab    owner / openedBy 可选；缺省 owner='user'、openedBy=undefined
```

用户占用但由 agent 开的 active 标签不再被原会话读取；用户自己开的 active 标签仍可读。真窗口
save→restore 读数：

```
create  takeover owner=user      A=false
create  handback owner=chat:A    A=true    B=true
saved   owner=chat:A openedBy=chat:A · owner=chat:B openedBy=chat:B
restore tab 1 owner=chat:A       A access=true
old     owner=user               no error
```

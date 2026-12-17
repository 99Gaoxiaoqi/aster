# 会话状态主人：`status` 与三件套的门

> 注：pi SDK 迁移（Lane B）已删除 `wireHistory` 与 `replaceConversation`/`appendWire`，`session.chat` 现在是 `PiChatRecord`。本页 §2 的读数和门表是 #194 当时的历史快照，当前门以 `src/agent/session-owner.ts` 与 `tests/session-state.test.ts` 为准。


> 卡：#190（设计）· #193（`status` 收门）· #194（`chat`/`transcript`/`wireHistory` 收门）
> 坐标：`src/agent/session-owner.ts` @ `30d9573`（本页所有行号都在这一版上量）
> 基线读数：`361e83f`（#194 的 base，树 `f0e10fc2`）

这一页记的是**这台机器现在是什么样**，不是设计稿。设计稿里的表有三处和代码不符；照稿子建门，
进程启动时就抛（见 §1.3）。凡与稿子不同处，这里写的是代码和它的行号。

## 1. `session.status`：一道门，一张表

### 1.1 量出来的东西

`#190` 在 `f26701e` 上数到：**18 个写点，散在 12 个函数里**，没有任何地方说得清有哪些转换。
`#193` 把 18 个写点全迁进 `setStatus(next, why)`，`index.ts` 里 `session.status =` 直接写点 **0**，
调用点 **18**（`grep -c "setStatus(" src/agent/index.ts`）。

写点在 `session-owner.ts:74`，就是一句 `session.status = next`。表在 `:51`：

```ts
const ALLOWED = {
  idle:    ['idle', 'running', 'error'],
  running: ['idle', 'running', 'error'],
  error:   ['idle', 'running']
}
```

读点仍是 `session.status`：门只管写，所以调用点形状不用变，壳（`session-state.ts`）因此不必持有函数
（`tests/session-state.test.ts` ④ 钉这一条）。

### 1.2 表里四条边是为代码加的，不是为稿子加的

设计稿只有 `idle -> running -> idle/error` 这一条主干。代码实际还走这四条，删掉就出事：

| 边 | 谁在走 | 删掉的后果 |
| --- | --- | --- |
| `idle -> idle` | `configure` 在本来就 idle 的壳上再写一次 idle（`index.ts:485`） | 进程启动时 `configure` 抛，`tests/agent-loop-live` 永远不回答 |
| `idle -> error` | `continueQueue` 给排队消息的图片问题记错（`index.ts:673`） | 把"留住这条消息并说明原因"变成一次崩溃 |
| `error -> running` | 失败后重新提问不经过 idle（`index.ts:612`，`beginPrompt:558` 只在 running/starting 拒） | 只有门自己的表格用例红；`tests/agent-status-retry` 补上真失败 + 真重试后才由行为见证 |
| `running -> running` | `run()` 每轮模型/工具都再写一次 running（`index.ts:1071`） | 任何用了工具的回合第二轮就抛；`tests/agent-loop-live` 当场红 |

拒绝的只有 `error -> error`：没有调用点，也没有理由给它造一个。拒绝是抛，不是忽略——一个悄悄停在原地的
状态正是这道门要让它显形的那种失败。

### 1.3 为什么这条值得写下来

按设计稿的表建门，第一次 `configure` 就抛（当时状态已经是 idle，而稿子的表里没有 `idle -> idle`），
表现是"agent 进程起来了、但从不回话"。这句话比表本身值钱：**表的来源必须是代码，不是稿子。**

## 2. `chat` / `transcript` / `wireHistory`：八道门

### 2.1 量出来的东西（`361e83f`）

```text
session.transcript =            22 处
session.chat =                  14 处      （grep 会把 3 个 session.chat === 也算进来 ⇒ 17，别混用）
session.wireHistory =            7 处
session.wireHistory.push         6 处
                                 ----
                                 49        ← 三件套本身
session.chat.messages =          1 处      （嵌套：configure 把 reload 出来的 running 改成 stopped）
                                 ----
                                 50        ← ⑧ 在 base 上会数到的总数
```

先前的文字把总数写成 49：那是三件套的 49，不含那处嵌套写。⑧ 除了三件套还扫嵌套写与原地改，
所以它的分母是 **50**；而提交 `27b265b` 的标题写的是 “red at 49 sites” —— 标题改不了，实际值记在这里。

50 个写点分布的形状只有两种：**七个地方把三件套一起写**（开关会话），**七个地方只改 chat 的一个字段**
（改名、引擎对、落盘），其余 35 个是长（追加/打补丁），剩下那 1 个是上面这处嵌套。

### 2.2 门和它的调用点

| 门 | 行 | 管什么 | 调用点（`361e83f` 上量） |
| --- | --- | --- | --- |
| `attachChat(chat \| null)` | `:124` | 三件套一次写；`null` = 两个空数组 | 8（`configure` 两次） |
| `patchChat(patch)` | `:137` | 只改 chat 的字段；`undefined` = 删掉该字段 | 8 |
| `replaceConversation(messages, wire)` | `:157` | 整份换掉、且不来自 chat（流式占位符清除） | 1 |
| `appendMessage(message)` | `:169` | 一条新回合/卡片；**拒绝重复 id** | 7 |
| `appendWire(entry)` | `:177` | 一条 wire 记录 | 6 |
| `appendUnchecked(message)` | `:188` | 流式占位符的第一段 | 1 |
| `patchMessage(id, patch)` | `:193` | 调用者相信那条消息在；**不在就抛** | 2 |
| `patchUnchecked(match, patch)` | `:205` | 流式文本、工具进度、停止清扫：**允许 0 命中** | 4 |

checked 与 unchecked 的差别不是勤快与偷懒，是两种真实情况：

- `patchMessage` 用在"卡片就在上面、刚刚 `find` 过"的地方（技能卡编辑/撤销）；那个 id 不在，说明有人
  在 `await` 期间换掉了对话，这时候抛比静默什么都不做强。
- `patchUnchecked` 用在一次回合里跑几百次（每个文本增量一次）或本来就允许 0 命中的地方（`markStopped`
  扫一个没有 running 的 transcript）。让它抛，就是把正常回合变成崩溃。
- `appendMessage` 查重复 id：`patchMessage`/`patchUnchecked` 都是按 id 找目标的，一个重复 id 会让补丁
  同时落到两条消息上（卡片改到答案上，或流式增量落到已完成的回合上）。

### 2.3 两条断言就是这道门的牙

`tests/session-state.test.ts`：

- ⑧ 三个字段（含 `session.chat.messages` 这种嵌套写、`.push` 这种原地改）只允许出现在
  `src/agent/session-owner.ts`，**每个字段的条数写死**（6 transcript / 2 chat / 2 wireHistory /
  1 `wireHistory.push` / 0 嵌套 / 0 原地改）。初装时（`27b265b`）它是红的，**红在 61 处**：
  `index.ts` 的 50 处加上门自己当时的 11 处（门在那笔提交里已经存在，也在扫描范围内）。
- ⑨ 每道门在 `index.ts` 里的调用点数写死。初装时八个门全是 0——"没有调用者的出口就是后门"这句话
  从注释变成了会红的数。它当场抓到一处：`attachChat` 是 8 个调用点，不是提交正文里当时写的 7 个。

## 3. exclusivity 门：一个槽位，四个出口（#203）

### 3.1 量出来的东西（base `020ff0a`）

```text
src/agent/index.ts   session.exclusiveAction =        5 处 / 4 个函数
                     let stopping                     1 处声明 + 4 处写 / 2 个函数（sendNowHost、stop）
exclusiveWorkConflict 的调用点                        5 处 / 4 个动作（skill-write 两处）
```

规则本身（`skill-write-gate.ts` 的 `exclusiveWorkConflict`）早就是纯函数且有表用例；**没被任何测试
看到过的是"持有"**——`index.ts` 需要 Electron parent port，import 就抛，所以占位/释放/只清自己那份
这三件事只能靠读源码。

最实际的一处缝：`beginSkillWrite` 先判冲突、隔两行才写 `exclusiveAction`，中间是 `endCurrentRun()` 与
新建 `abortController`。今天它们都不 await，所以插不进东西——**那是当前函数体的性质，不是接口的性质**。

### 3.2 门和它的出口

全部在 `session-owner.ts`，`exclusiveAction` 与 `stopping` 都成了这个文件的模块级状态（壳里已经删掉）。

| 出口 | 管什么 | 调用点 |
| --- | --- | --- |
| `exclusiveConflict(action)` | 只问不占：给 `openChat` 这种要拒绝但不持有的地方 | 2（openChat、answerSkillQuestion 的前置判断） |
| `claimExclusive(action)` | 判冲突 + 置位，**同一函数、无 await 在中间** | 1（beginSkillWrite） |
| `releaseExclusive(action)` | 只清自己那份（保留 `=== action`） | 2（两个技能流程的 `finally`） |
| `withExclusive(action, fn)` | 首个 await 前占、`finally` 里放 | 2（编辑、撤销） |
| `beginStopWait()` / `endStopWait()` | `stopping`：状态字已是 idle，但 Stop 还在等工具 | 2 + 2（sendNowHost、stop） |

`withExclusive` 现在自己判冲突（以前是调用点先判、它只置位）。两处卡编辑/撤销的拒绝文案与时机不变，
因为它本来就是"判完立刻置位"的同步序列；把判断折进门里只是让这条不再依赖调用点自觉。

一处**收窄**要说清：同一个动作重入 `withExclusive` 现在会被拒（busy 时 claim 抛）。今天没有这样的调用，
两个持有者占同一个槽位本来就是这个门要挡的那类 bug。

### 3.3 断言

`tests/session-state.test.ts` ⑬：`session.exclusiveAction` 在 `src` 里 0 处；`stopping` 的赋值只在
`session-owner.ts`（3 处 = 声明 + 开 + 关），`exclusiveAction` 的赋值只在 `session-owner.ts`（2 处）。
在 base `020ff0a` 上它是红的（`index.ts` 那 5 处 shell 写点），在 `#203` 的 tip 上绿。

`tests/exclusive-gate.test.ts`：占位对四个动作都关门、拒绝不扰动持有者、release 只清自己那份、
`withExclusive` 跨 await 持有且失败也释放、状态表经门复算、Stop 等待期间状态字 idle 也关门。

## 4. 怎么复核

```bash
node scripts/arch-gates.mjs --json                     # 冻结值 / 四闸（index.ts 现 1374 logic）
grep -c "setStatus(" src/agent/index.ts                # 18
git grep -nP "session\.(transcript|chat|wireHistory)\s*=(?!=)" -- src   # 只应剩 session-owner.ts
git grep -n "session\.exclusiveAction" -- src          # 0 处（#203 起这两个字段不在壳里）
git grep -n "stopping = " -- src/agent                 # 3 处，全在 session-owner.ts
node scripts/run-tests.mjs --concurrency 3             # ⑦ ⑧ ⑨ 全在里面
```

冻结值是 `GRANDFATHERED['agent/index.ts']`（`scripts/arch-gates.mjs`）。本页 §1–§2 里的 1642 是
`#194` 当时的读数；之后每一刀都在同一笔里下调（#196 A、#199 B、#202 C），**#203 之后是 1374**。
等式闸在冻结值和实测不符时直接红，这就是它该做的事。

一处过程失误，记在这里而不是藏起来：冻结值是在第五笔（`30d9573`）才改的，所以 **`4142928`（实测 1664）
与 `53c417e`（实测 1642）这两个提交边界上等式闸是红的**，tip 才绿。卡面要求“冻结表同笔下调”——这一刀
没做到，行为无影响，但“每个提交边界都站得住”不成立。重写历史会换 sha、让已经验过的读数作废，所以
不改写；知道这一点的人在回翻 `git bisect` 时不要把它当成回归。

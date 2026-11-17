# 外部 agent 的权限模型（线 J）

**状态：模型已写成会判定的代码并有测试；模型已在一真实 stdio 会话里逐条拒绝过；浏览器效果仍是 canned。不合并、不接线。**

上一轮（线 F）回答的是"能不能接"。这一份回答的是"接进来之后，什么许什么不许，以及**不许的时候调用方看见什么**"。
两份的关系是：`docs/external-agent-spike.md` 证明传输层通，这一份证明**门装上了并且会响**。

代码：`src/agent/external-permissions.ts`（纯函数，无 IO，未接线）· 测试：`tests/external-permissions.test.ts`（22 条）
真连接演示：`node scripts/external-agent-spike.mjs --permissions`（12 项）

---

## 1. 已经验证到哪一步（可复现）

```
npm test                                            我的 22 条全绿；01:22 全套 720 / 719 过 / 0 红 / 1 跳过
node scripts/external-agent-spike.mjs --permissions  12 项全绿，exit=0
node scripts/external-agent-spike.mjs --selftest     上一轮的 7 项仍然全绿，exit=0
```

（全套那个数带时刻，因为它每小时都在变：这一轮 710 → 720，中间几红都是别人正在写的。**以你自己跑的那一次为准**；不变的是“我这份 22 条”和下面两行脚本。）

（测试不能直接 `node --test tests/*.ts` 跑：本仓库是 `"type": "commonjs"`，`.ts` 里的 `import` 会被当 CJS 拒掉 —— 入口是 `npm test`，它先编译再跑 `node:test`。）

真连接那 12 项（同一进程里起 server、走 stdio、判定的代码就是上面那个模块**编译出来的同一份**）：

```
ok    initialize answers with the permissions server
ok    the client is offered three read tools and three write tools
ok    list_tabs shows one tab of each owner, so ownership is visible   [user,agent,external]
ok    reading the client's own tab is allowed without a grant
ok    reading the user's tab is refused, and the refusal says which code
ok    the granted origin navigates for real over stdio
ok    a lookalike origin is refused
ok    a scheme downgrade is refused
ok    a file URL is refused and named as such
ok    a write on the user's tab is refused even with a grant
ok    the client cannot grant itself a permission: there is no such tool
ok    a second session starts without the first one's grant
```

**红过没有**（这一节比上一节重要）。往模块里注入三种真会发生的缺陷，各跑一次：

```
注入 ①  把 origin 相等判定改成前缀匹配（origin.startsWith(grant.origin)）
        测试   not ok 7  a prefix lookalike is not covered
               not ok 9  a different port is not covered            → 20/22
        真连接 FAIL  a lookalike origin is refused                 → exit=1

注入 ②  把未分类工具默认打开（TIERS[name] ?? 'read'）
        测试   not ok 18 an unclassified tool is refused: the default is closed
               not ok 22 every refusal is a sentence naming the tool   → 20/22

注入 ③  去掉"用户自己的标签不许外部写"这条边界
        测试   not ok 15 no grant lets an outside client act on the user's own tab
               并且 tsc 直接报 TS18048：守卫一去掉，编译器先发现 tab 可能为空
```

三次注入后都从 `%TEMP%` 备份还原，**还原后 sha256 与注入前逐字节相同**（`308950C3…4319`）。

---

## 2. 五条规则

### ① 归属：外部 client 开的标签是第三种主人

```
owner: 'user' | 'agent' | 'external'      ← external 与 agent 并列，不是 agent 的一种
```

理由不是分类癖：`agent` 的标签是"应用里的助手在用"，`external` 的标签是"**应用外**的东西在用"，两者对着同一条用户标签需要给出不同答案，标签栏上也必须说不同的话。用户得能一眼看出"这个页面是外面来的"，否则整份模型只是自证。

> `list_tabs` 会把三种 owner 一起返回（演示第 3 项），所以"这是谁开的"对调用方也是可见的，不是只有用户能看到。

### ② 只读默认：读不需要问，写不需要猜

```
默认授予      list_tabs  read_tab(自己的标签)  screenshot_tab
永远不默认    navigate_tab  click  type_text
```

"不要猜"的含义是**未分类即拒绝**：`TIERS` 里查不到的工具一律回 `unknown-tool`。这样以后往 server 上加一个新工具，它默认是被拒的，直到有人在 `TIERS` 里给它定级 —— 反过来（默认许）等于每加一个工具就悄悄多一条没人审过的权限。

一个刻意的收窄：**读别人的标签也要授权**。

```
读自己的标签     允许（自己开的，本来就是自己要看的东西）
读用户的标签     要一条该 origin 的 read 授权      ← 这里收紧过
```

因为用户自己的标签常常是登录态页面，读它等于用用户的身份取内容。这一条我已经按安全侧实现，**但它是个产品决定**：如果 owner/Cindy 认为"列出来就该能读"，改的是 `decide()` 里 `read` 分支的一处判断，测试里第 4 条会跟着变。

### ③ 按 origin 授予：一条授权只盖一个来源

比较的是**规范化后的 origin 逐字相等**，不是前缀、不是子串、不是"同域名就算"：

| 已授予 | 这次调用 | 结果 | 为什么 |
|---|---|---|---|
| `https://example.com` | `https://example.com/login` | 许 | 同 origin，路径无关 |
| `https://example.com` | `https://EXAMPLE.com/` | 许 | 主机名大小写无意义 |
| `https://example.com` | `https://example.com:443/x` | 许 | 默认端口规范化后相同 |
| `https://example.com` | `https://example.com.evil.tld/` | 拒 | 前缀像，origin 不同 |
| `https://example.com` | `http://example.com/` | 拒 | 降级到明文 |
| `https://example.com` | `https://example.com:8443/` | 拒 | 端口不同 |
| `https://*.example.com` | `https://a.example.com` | 许 | 通配只盖多一层 |
| `https://*.example.com` | `https://example.com` | 拒 | 裸域不是自己的子域 |
| `https://*.example.com` | `https://example.com.evil.tld` | 拒 | 点号挡住了后缀伪装 |
| `https://*.example.com` | `https://a.example.com:8443` | 拒 | 通配不跨端口 |

非 http(s) 的 URL **连授都不能授**：`file://` 读磁盘、`aster://` 进应用自己的页面、`javascript:`/`data:` 是穿了 URL 外衣的代码。`normalizeOrigin()` 对这几种返回 `null`，而 `null` 在判定里永远不通过 —— 不是"没有 origin 要检查所以放行"。

还有一条**授权与目标不同源**的情形，写在判定里但需要接线时才生效：`navigate_tab` 检查的是**目的地**的 origin，不是标签当前所在的 origin。授权 `A` 不代表允许从 `A` 跳到 `B`；跳到 `B` 要 `B` 的授权。

### ④ 会话结束即失效

授权只活在 session 对象里，`endSession()` 把 grants **清空**（不是打一个 expired 标记），此后同一个对象也一直是拒的。

而且这个模块**结构上没有办法把授权写下来**：没有序列化函数、没有 `writeFileSync`、没有 `localStorage`。这一条有测试（第 21 条）扫模块自己的导出名和源码，不是靠注释承诺克制 —— 「能被写下来的授权，就是能活过它那次会话的授权」。

演示第 12 项验的就是它：第一个会话带着 `write https://example.com` 的授权，第二个会话（同一个人、同一个脚本、同一台机器）**在同一 origin 上被拒**。

### ⑤ 拒绝必须有声音

拒绝是一个**值**，不是一个空的成功：

```ts
{ allowed: false, code: 'origin-not-granted', reason: '…一句人话…', grant: { tier, origin } | null }
```

- `code` 是可判定的（`session-ended` / `unknown-tool` / `scheme-not-allowed` / `origin-unparsable` / `origin-not-granted` / `not-your-tab` / `user-tab-not-granted` / `unknown-tab`），调用方按它决定下一步；
- `reason` 必须**点名工具、点名 origin、给出出路**；`grant: null` 是"调用方做什么都没用"（例如碰了用户自己的标签）；
- 到了协议层，拒绝回的是 MCP 的 **tool error**（`isError: true`），不是"成功的空结果"——两者对只读 `success` 的调用方无法区分，而这正是这套东西存在的理由。

实际回给调用方的四句（一字未改）：

```
user-tab-not-granted: read_tab was refused: tab "1" belongs to the user and may hold a signed-in
  session. Reading it needs a read grant for https://mail.example.com.
origin-not-granted: navigate_tab was refused: this session has no write grant for
  https://example.com.evil.tld. A person can grant it in Aster; the client cannot grant it to itself.
scheme-not-allowed: navigate_tab was refused: "file" is not http or https. Only web origins can be
  driven from outside; anything else reaches the disk or the app itself.
not-your-tab: click was refused: tab "1" belongs to the user. An outside client may not act on the
  user's own tab, and no grant lifts this - only the user handing the tab over does.
```

第 22 条测试跑过所有拒绝分支，断言每句都含工具名、长度够用、且**不含 ok/success 字样**。

---

## 3. 这个功能失败的时候，用户会看到什么

（这一轮要求每条线都答这一问，所以单列一节。）

| 失败形态 | 用户看到 | 调用方看到 |
|---|---|---|
| 外部 client 想写一个没授权的来源 | 标签**没有动**；一次授权请求，写明"哪一项、哪个 origin" | `origin-not-granted` + 需要哪条授权 |
| 想读用户自己的登录页 | 该标签**没有被读** | `user-tab-not-granted` + 要哪条 read 授权 |
| 想碰用户自己的标签（写） | 该标签**没有被碰**；这不是授权能解决的事，只能"接管" | `not-your-tab`，且 `grant: null` |
| 想去 `file://` / `aster://` | 什么都没发生 | `scheme-not-allowed`，点名那个 scheme |
| 会话断了还继续调 | 一切照旧，只是外部动不了 | `session-ended`，并说明新会话从只读开始 |
| 用了不存在的工具 | 什么都没发生 | `unknown-tool`（默认关闭的结果） |
| 标签 id 打错 | **不会落到别的标签上** | `unknown-tab` |

最后一行是刻意设计的：`tabId: '99'` 不存在时**不**退回到"当前标签"。一个打错 id 的调用如果安静地作用到另一个标签上，它对请求是对的、对页面是错的 —— 那是比报错糟糕得多的失败。

---

## 4. 没验到什么（这句话比上面都重要）

- **浏览器效果仍是 canned**。允许的那次 `navigate_tab` 走完了真 stdio、真判定，但**没有真的推动一个标签**（结果里每条都带 `spike-data: canned`）。判定是真的，副作用是假的。
- **没在真的 Claude Code / Cursor 里装载过**。只证明我们的帧、工具表和拒绝形状对。
- **"当前标签"的组别语义是模型约定，不是实现事实**：模型里 `tabId` 省略 = **外部 client 自己那组**的活动标签，不是窗口的活动标签；真的接上去时 `browser-manager` 要有"按 owner 分组取活动标签"的能力（这一条我给 Cindy 的一行里写了）。
- **重定向没有管**：授权按目的地检查，但一次跳转后落到别处的那一跳不在这个纯函数能看到的范围内。接线时必须在每一跳后重新判一次（`fetch-page` 的每跳重校验是同一种写法）。
- **没有并发/多会话共用一条授权的语义**：现在是一个会话一份，不共享。

---

## 5. 接线需要什么（给 Cindy 的一行）

```text
我要 aster:mcp:start，参数 (mode: 'stdio' | 'off')，返回 { running: boolean, protocolVersion: string }
外加 aster:tab:list-by-owner，参数 (owner: 'external')，返回 { tabId, url, active }[]   ← 模型要"自己那组的活动标签"
```

**但先说清：这两条现在都不该存在。** 门已经装好并有测试，门外还没有人 —— 这是正确的中间状态（`tests/unwired-modules.test.ts` 里为它留了一条记录，理由写的是"接线点是 `src/main/index.ts` 里的 `aster:mcp:start`，在授权策略被批准之前不该存在"）。先接通道再补权限，等于先开门再想装锁。

需要 owner / Cindy 拍板的两件事：

1. **读用户自己的标签是否也要授权**（我按"要"实现了，收窄的一侧）；
2. **写权限默认关闭**（我按"关闭"实现了，且客户端无法自助授予）。

这两条都是产品决定，不是实现细节；定了之后模型里各是一处判断。

---

## 6. 这一轮我最想让人核对的一件事

`grant` **不是**一个工具。演示第 11 项专门试了 `tools/call grant`，回的是 `unknown-tool`。

这不是漏做，是模型的形状：授权只能由**窗口前的人**在 Aster 里点，外部 client 无论怎么调都拿不到扩大权限的入口。演示里那条 `write https://example.com` 是**启动参数**，即"人在客户端连上来之前就已经点过了"——这个不对称就是设计本身。

如果有一天有人为了"方便联调"加了一个 grant 工具，这一份里的 ③④⑤ 会同时失效，而所有测试仍然是绿的。

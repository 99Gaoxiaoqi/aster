# 待验证清单（第三层：只有按钮能给的证据）

owner 说：**先不验，等项目差不多完成了再一个一个来**。所以这份文件是"按键清单"，不是待办故障列表——每一条的代码和第 1、2 层证据都已到位，缺的只是"有人在真窗口里按一下"。

按下去时，**看到别的现象也算一条信息**：每条都写了"没发生"的几种可能，它们指向不同的环节。

格式：`按什么 → 应该看到 → 看到别的算什么`

---

## A. 身份与登录（最贵的一条）

> 最后验证 **v0.35.2**（owner，2026-11-18）· 结论：**通过**

```
按  https://accounts.google.com 正常登录一次（或者任意"用 Google 登录"的网站）
看  进到账号页 / 或要求两步验证
没  仍提示 "此浏览器或应用可能不安全"
```

**✅ 已验证 2026-11-18，v0.35.2（owner 按的，原话「可以了」）**

这条花了最久，因为它被误判了三次，每次的教训都留在这儿：

```
第一次  v0.26.1  失败：缺 userAgentData.brands、sec-ch-ua 头缺失
        修完在 v0.26.2 上仍未真窗口验证           ⇒ 证据缺口，不是修复
第二次  v0.34.2~4 失败：头说 Google Chrome、页面说 Chromium、grease 99 vs 8、
        getHighEntropyValues 从未接管、languages 是 zh-Hans-CN
        三个面改到逐字一致，**仍然被拒**      ⇒ 说明"值一样"不是判据
第三次  v0.35.2  通过：换成 jackwener/electron 的构建，身份由 C++ 生成
```

**真正的结论**：这些值不是"设对了就好"，而是**必须由引擎自己产生**。应用层 setUserAgent 会丢掉
Chromium 的 client hints——所以 JS 越努力对齐，越像"一个在模仿自己的浏览器"。

**以后看到这条的前提变了要重验**：换回标准 Electron、或那个 fork 停更、或改了任何身份代码。

机器判据有两层：

- `npm run runtime:check` 比对 `node_modules/electron/dist/electron.exe` 的 SHA-256（fork 为 `2c6ce784…`）；stock Electron 即使版本号也是 45.3.0，也会打印 `dev=stock Electron, not identity evidence` 并非零退出。
- `scripts/record-build.mjs` 在存在 `release/win-unpacked/resources/app.asar` 时，断言 `release/win-unpacked/Aster.exe` 的 SHA-256 等于同一个 fork 哈希；不匹配就拒绝写 build record。

`%APPDATA%\aster\runtime.json` 的 `vendor` 仍可作为运行期诊断（非空说明 `process.versions.kaze` 存在），但它不是安装/打包身份的替代判据。

## B. 标签与配额

> 最后验证 **无** —— 从没有人在真窗口按过 · 结论：**未知**

```
按  右键标签 → 「关闭其他标签」
看  其余标签关闭，当前这个留下；固定标签留下
没  菜单里没有这一行     ⇒ 菜单模板没重新加载（重启一次再试）
    点了没反应           ⇒ aster:tabs:closeOthers 没到主进程
    固定标签也被关了     ⇒ pinnedUrls 没传进来

按  刚关掉之后按 Ctrl+Shift+T
看  一个个恢复刚才关掉的标签
没  恢复不出来           ⇒ 关闭时快照没进 reopen 栈

按  连开 21 个标签，来回切
看  超过 20 个有页面时，最久没用的被挂起（切回去会重载）
没  全部都在加载          ⇒ 唤醒配额没进 activate
    想切的那个也打不开    ⇒ 没地方腾名额，应该弹系统通知说清
```

## C. 历史与搜索

> 最后验证 **无** —— 从没有人在真窗口按过 · 结论：**未知**

```
按  Ctrl+K 输两个字的站名（先随便访问几个网站）
看  出现历史行，一页一条，按访问次数与近因排；域名前缀命中排前面
没  没有历史行        ⇒ 调色板没拿到 suggest
    有行但顺序等于时间  ⇒ 读的是 undefined 字段（这条我今晚犯过）

按  设置 → 站点权限，看有没有你允许过的站点
看  一行一个站点，带"多久之前"，右侧能撤销
没  说"还没有记住任何站点权限" ⇒ 记住没落盘
```

## D. 模型与 Agent

> 最后验证 **无** —— 从没有人在真窗口按过 · 结论：**未知**

```
按  对 Agent 说"截个图看看现在页面长什么样"，然后问它图里某处写了什么
看  它答出页面上真实存在的文字
没  它说看不到 / 让你描述  ⇒ 图片没作为 image part 发出去（这一条今晚修过，值得优先验）

按  让 Agent 打开一个很慢的页面，然后按停止
看  2 秒内停下来，并说明"还有哪些调用没结束"
没  界面显示停了但标签仍在转  ⇒ inflight 没登记到

按  新建对话，问"我有哪些保存的技能"
看  直接说出技能名（不用先调 list_skills）
没  说"我没有保存的技能"      ⇒ 技能目录没进这一轮的 systemPrompt
```

## E. 外观

> 最后验证 **v0.5.4**（真机，浅色主题与五个布局数）· 结论：**通过**；之后新增的组件未按过

```
按  设置 → 主题 → 深色
看  整个窗口跟着变（不只是聊天区），下次启动仍是深色
没  只有一部分变 ⇒ 静态页 / 窗口背景 / nativeTheme 三处有一处没跟

按  设置 → 默认浏览器
看  说清"是不是默认"，按钮写的是"打开系统设置"而不是"设为默认"
```

## F. 广告拦截

> 最后验证 **无** —— 从没有人在真窗口按过 · 结论：**未知**

```
按  打开开关 → devtools 的 Network → 访问一个带第三方广告脚本的页面
看  那条广告请求状态是 blocked（被取消）
没  仍是 200            ⇒ onBeforeRequest 读到的开关是旧状态
    没有任何 blocked    ⇒ 规则没编进来
    页面白屏            ⇒ 拦错了主框架
```

---

## G. 会话分层（迁移做错会把已登录站点全部踢下线）

> 最后验证 **2026-12-16（#212，main 43b12c9）** —— 真窗口五条已按 · 结论：**有缺陷（仅第 1 条）**；第 2–5 条 PASS，阶段 2 迁移修复（#215）后的复验**待验**。

```
先决条件：设置项 sessionLayout = 'split'，并且已经发生过一次迁移
按  升级后**第一次启动、什么页面都还没打开**的时候
看  之前登录着的站点（挑 2–3 个）重开后**仍然是登录状态**
没  全部退出登录          ⇒ 迁移没跑或跑失败；看壳层顶部有没有"有 N 个站点无法迁移登录态"
    一部分退出、一部分在  ⇒ 这是**已知缺口**（cookie 迁了，localStorage 没迁），不是 bug，
                            但必须和"全部退出"区分开，后者才是 R1

按  打开一个隐私标签，登录任意站点，关掉整个应用，重新打开应用，再开一个隐私标签，访问那个站点
看  是**未登录**状态，且地址栏没有该站点的历史补全
没  仍然是登录的        ⇒ 隐私分区被写进磁盘了（persist: 泄漏）。**这是最严重的一条**，
                          因为它不会有任何别的东西报错

按  普通标签里登录站点 A，然后隐私标签打开站点 A
看  隐私标签里是未登录的
没  隐私标签里已登录    ⇒ 两个标签同一个 session，"分层"只是一次改名

按  在 split 布局下访问一个会申请摄像头/麦克风的页面
看  仍然弹系统询问（和分层前一样）
没  不询问就直接给了    ⇒ 权限 handler 没装到新分区。**这条只能靠"故意访问摄像头"验**，
                          没有别的信号；代码里 handlerGaps() 能提前查出来，但它查的是计划不是现实

按  设置里把 sessionLayout 改回 'shared'，重启
看  能用，并且之前 split 期间的登录态**看不见了**（数据没删，只是另一个分区）
没  崩溃              ⇒ 回退路径坏了，比迁移失败更严重
```

**#212 真窗口结果（2026-12-16，main 43b12c9）**：

- **第 1 条：有缺陷（R1）**。独立 `ASTER_USER_DATA` 先以 `shared` 登录三个本地 host（`127.0.0.1/.2/.3`，均写入持久 HttpOnly cookie + localStorage），写入 `sessionLayout: 'split'` 后重启；此时只开 newtab，逐个打开三站 `/whoami`，**A/B/C 3/3 全部 `cookie=no`、`localStorage=null`、服务端 `cookie=false`**，profile 根无 `session-migration.json`，shell 无“需要重新登录”提示。源码旁证：`planCookieCopy` / `migrationNotice` 在 43b12c9 全仓零调用点。
- **复现步骤**：① `ASTER_USER_DATA=<新目录> electron .`，默认 `shared`；普通标签登录 3 个不同 host，确认服务端 cookie 与 localStorage，关闭标签后正常退出。② 同一 profile 再启动，`window.aster.behaviour.write({sessionLayout:'split'})` 后退出。③ 再启动，打开三站 `/whoami`；记录 cookie/localStorage、`session-migration.json` 是否存在、是否有提示。
- **第 2–5 条：PASS**（隐私标签重启后未登录且 `Partitions/aster-private` 不存在；普通标签与隐私标签隔离；split 下摄像头权限仍弹系统询问；设回 `shared` 后应用正常且 split 数据仍在）。
- **修复后复验：待验**。`#215` 实施阶段 2（2a 读 defaultSession cookie → 2b 逐条写 `persist:aster-web`，失败计数 → 2c 写 `session-migration.json`）后，需按同一步骤重验三站登录态与失败提示。

**构造不出来的**：迁移中途失败的提示（需要一次真实的 cookie 复制失败）。在 #212 的 main 43b12c9 上三站 3/3 全部退出且无标记/提示；#215 之后仍需真窗口复验失败提示是否出现。


## 已知不稳定（停工时刻记录，未修）

**`tests/mcp-client.test.ts:147` — `a remote http server is discovered and called through a real socket`**

它在同一个 tag 内容（`v0.43.1` / `1d36c8c`）、同一台机器、前后相隔一分钟的两次运行里给出过两个结果：

```
21:25:25   1105 tests / 1103 pass / 1 fail / 1 skipped   <- 红：tests/mcp-client.test.ts:147
21:26:27   1105 tests / 1104 pass / 0 fail / 1 skipped   <- 同一棵树，绿
```

失败信息 `not ready: fetch failed`。失败信息是 `not ready: fetch failed`。所以它是**偶发**，不是某个提交的缺陷。

为什么记在这里而不是直接修：停工令下不写代码。但这件事的性质比"一条测试不稳"重——**它跑在发布闸里**，
`--green` 会跑套件，因此一条偶发就能把一个干净的 tag 判红。判红之后，人的第一个反应是"这版坏了"，
而真实情况是"这次运气不好"。

修的时候两条判据（Noel 提的两个方案，取后者）：

```
· 重试可以，但**必须留下第一次的 cause**。重试成功之后把第一次的失败藏起来，等于把偶发变成不可见。
· 判据：一条"偶尔红"的闸，比一条"一直红"的闸更危险——一直红的会被修，偶尔红的会被习惯。
```

## motion 闸的两处盲区（2026-12-14，读数与版本一起记）

不是"闸不再会红"，是"套件内的那个并发源被移出测量窗口，串行段形状稳定 N 次"。
"独占"只到"本仓套件内不再与其它测试文件并发"，不到"机器上只有它"。

下面两条是分开的两件事：第二条是这条闸今天真正卖的东西的边界，第一条是它为什么不能再当判据。

### 一、`longTasks` 在并行环境会偶然读到 1（一次，未复现）⇒ 不能当判据

```
作者那台（改前的脚本，longTasks 仍为判据）：36 次运行 / 180 个场景测量，恒 0
                                            另加 buffered:true 6 次 / 30 个测量，仍恒 0
Susan 那台（改前的脚本，main 391203e 工作区）：3 次整轮 probe = 15 个场景测量，恒 0
红的那一次：套件并行（concurrency 3）时出现过 1 次 `overlay: 1 long task(s)`
⇒ 只写到证据这一层：独占跑为 0，并行跑时见过一次 1，**未在受控负载下复现**
⇒ 不写"负载引起的"：没有在受控负载下取过读数
```

判据：一条在独占环境恒 0、在并发环境偶发 1 的闸，红的时候不指向代码。因此它从判据里移出，只打印。

### 二、`p95` / `over20` 对小元素的布局动画不敏感

```
20 个对话框的入场改成动画 width/height：四次运行，p95 从未动过（16.7ms），
                                        其中一次记录到 1 个 116ms 长任务，另外三次 0
50 个 tab 行动画 height：无效果（0 → auto 不可插值，动画根本没跑）
50 个 tab 行动画 margin-top，再改 letter-spacing：无效果，帧长仍停在 16.7ms
⇒ 能抓住的是**持续**的布局抖动：500 行列表持续动画 letter-spacing/padding-left
  ⇒ 五个场景全部红（p95 33.3–33.4ms，各 4–37 帧 >20ms）
  ⇒ 配方在 `scripts/motion-probe.mjs` 的 `--prove-red`，可复跑
```

判据：只花一帧、或发生在小元素上的布局动画，这条闸抓不到。这是这一笔换来的边界，写在这里而不是等它下次红的时候再解释。
## 一条给"面板/状态"类验证的前提（Noel）

可达性不等于使用频率。agent 五种在场状态里，`running` 与 `error` 只在**工具边界**可达（agent 真的对某张标签发起工具调用），
所以一个只开网页、不做工具调用的会话会一直停在 `idle`。

验证时若看到面板总显示"就绪"，那不是面板坏了——**这是按"事件来源存在"统计的可达性，不是按真实使用频率**。
H 组与 D 组看到这个现象时，判据是"这一轮有没有发生过工具调用"，不是"面板有没有反应"。

## H. 首次启动向导（L4）

```
最后验证 无 —— 从没有人在真窗口按过 · 结论：未知
d175480 / 9a62406 里已有：三步向导、书签扫描、导入去重、跳过后不再问（代码与 834 条测试）
但代码存在不等于有人按过：这一组在有人按完之前，一律写「未知」。
```

**为什么这一组要单独写一串前置断言**：向导只在「从没答过」的 profile 上出现，而在本机默认 profile 上它**本来就不会出现**（`settings.json` 缺 `firstRunDone` 键 ⇒ 解析成 `true`）。不先证明跑在临时 profile 上，就会把「正确行为」记成「功能坏了」；反过来，参数拼错时会静默跑在默认 profile 上，也不报错。

```powershell
$profile = Join-Path $env:TEMP ("aster-firstrun-" + [guid]::NewGuid().ToString('N').Substring(0,8))
$ownerHash = (Get-FileHash "$env:APPDATA\aster\settings.json" -Algorithm SHA256).Hash

.\node_modules\electron\dist\electron.exe . "--user-data-dir=$profile"
# 注意：两个 ASCII 连字符。写成 `-–`（连字符 + en-dash）会被静默忽略。

# ① 这个 profile 真的被用了。**必须在应用退出之后查，且三选一**：
#    `Preferences` 在**已有 profile** 上不是每次启动都写（实测 mtime 晚于启动约 3 分钟，可能在退出时 flush）；
#    这条读数**不能回答“全新 profile 首启会不会立刻创建它”**，所以不依赖首启时序，一律退出后再查。
#    `Local State` 可能几天才写一次；`lockfile` 启动即建、退出即删，退出后拿它一定会假红。
$used = @('Local State', 'Preferences', 'Network') | Where-Object { Test-Path (Join-Path $profile $_) }
if ($used.Count -eq 0) { '本轮无效：应用没用这个目录' }

# ② 点完「跳过」之后，答案真的落盘了
(Get-Content (Join-Path $profile 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json).firstRunDone

# ③ 同一个 $profile 再启动一次：向导不再出现，且上面的三选一仍然成立（证明这次也真启动了）

# ④ owner 的数据没被碰（哈希比 mtime 硬：mtime 精度与「读了但没写」都影响不到它）
(Get-FileHash "$env:APPDATA\aster\settings.json" -Algorithm SHA256).Hash -eq $ownerHash
```

```
① 为假 ⇒ 本轮无效（不是「未通过」）：命令没生效，后面的观察都不算数
② 抛异常或不是 true ⇒ 未通过：向导问了但没记住
③ 又出现向导 ⇒ 未通过；三选一都不存在 ⇒ 这次启动没发生，观察无效
④ 为假 ⇒ 立刻停手并报告：碰了 owner 的数据
```

**两条写过就忘的判据，留在这里是为了下次不必再踩**：

```
断言要能区分「我怀疑的两种可能」。区分不了的不是证据，是装饰。
  （曾写过「owner 的 settings.json mtime 未变」作为隔离证据：跑对了成立，「flag 没生效、跑在默认 profile」也成立。）
断言不能依赖「被验证对象正常工作时才有的副作用」。
  （曾写过「启动后临时目录里有 settings.json」：向导不写盘是正常状态，于是正确运行会被判成本轮无效。）
```

## I. 标签缩略图 / CPU 提示 / 标签休眠（L8）

```
最后验证 无 —— 从没有人在真窗口看过这三样 · 结论：未知
代码面   第 2 层：tab-sleep.ts(8 条) · page-previews.ts(6 条) · cpu-monitor.ts(7 条)，均在 0.40.0 里
ton通道   三条都还没有：aster:sleep:run / aster:preview:get / aster:cpu:watch
            ⇒ `rg "aster:sleep:run|aster:preview:get|aster:cpu:watch" src` 在 ec1effa 上是 0 命中
```

**为什么“有测试”不等于“这一层做完”**：三个模块都是纯函数，它们描述的规则可以被测试钉住（谁该睡、多少张、多久算持续），但三样东西本身都要真实渲染进程才存在：缩略图要有页面绘制、CPU 要真跑满、休眠要真卸载再唤醒。**代码在、通道不在、窗口没按过——这三句要分开写。**

```
要看的（等通道接了之后）
  ① 鼠标停在标签上 ⇒ 出现缩略图，深色主题下截图也是深色，超过 24 张时最旧的消失
  ② 后台放一个吃满 CPU 的页面 ⇒ 约 15 秒后出现一次提示；页面降下来约 5 秒后提示消失；
     再次吃满 ⇒ 再出现一次（而不是永远不再出现）
  ③ 后台闲置标签睡下 ⇒ 点回来时回到**原来那一页**（不是首页、不是空白）
     pinned 与 aster:// 标签从不睡；agent 标签默认不睡
```

```
什么算“没发生”
  缩略图始终空白 · 提示每次采样都闪 · 唤醒后停在 about:blank 或另一页
  ⇒ 这三种都写“未通过”，不写“看起来正常”
```

## J. 换语言（L1）

```
最后验证 无 —— 从没有人在真窗口切过一次语言 · 结论：未知
代码面   第 2 层：词表 zh/en 双向对等 · 24 个文件进 CONVERTED 清单 · 闸 5 条
         982 pass / 2 fail（两条都在别人的 lane：schedule-view / site-panel 未接线、site-trust 登记过期）
入口     设置 → 外观 → 语言（跟随系统 / 中文 / English），主题下面一行
         settings.tsx 里 LANGUAGE_OPTIONS + chooseLanguage()，走 aster:settings:language
```

**按什么**
```
1. 打开 设置 → 外观，语言那一行应当显示「跟随系统」（或你上次选的）
2. 切到 English，整页文字应当立刻变成英文
3. 切回中文，应当变回中文
4. 切到 English 之后关掉设置、重开，语言应当还是 English（落盘生效）
```

**应该看到**
```
· 第 2 步切完不需要重启，弹窗里的字当场换
· 第 4 步重开还是 English ⇒ 写入真的落盘了，不是只改了内存
· 没有任何一处出现 ⟦missing:xxx⟧ 标记（出现即表示某个 key 两语缺一个）
· 对话框没有横向滚动条、文字没有被裁掉（英文普遍更长，这里最容易溢出）
```

**什么算没发生**
```
· 切完语言没变 ⇒ 通道没接或写入没落盘
· 重启后变回中文 ⇒ 只改了内存，settings.json 没写
· 某块文字仍是中文/仍是英文 ⇒ 那一处没进词表（告诉我是哪个界面，我按界面定位文件）
· 出现 ⟦missing:…⟧ ⇒ 词表缺 key，把标记里的名字给我
· 出现横向滚动条或文字被裁 ⇒ 布局没跟随长度变化，这是「换语言不许溢出」的具体形态
```

## K. 真窗口验证碰的是**谁的**数据（所有小节的前提）

```
最后验证 无 · 结论：未知（这一节不是功能，是方法）
```

**先说结论**：**在这次停工之前，这个仓跑起来时没有可靠的隔离**——机制写好了但没接上，同一判断还有两份实现。
截至 `v0.43.2`（`d117aca`）机制已实现、已应用、已提交（见下面 ③），所以这一节的其余部分应当读作**经过，而不是现状**。
保留下来的原因是它记录了代价：一次"以为隔离了"的验证改写了 owner 的真实数据。

```
历史上：rg "setPath('userData'" src  → 0 命中
所有存储都从 app.getPath('userData') 派生（18 处：settings / spaces / bookmarks / history /
activity.db / keybindings / zoom / skills / chats / mcp.json / site-permissions …）
⇒ 默认 = %APPDATA%\aster = 这台机器上 owner 真实在用的那份
```

**所以任何一次"真窗口验证"，读写的都是真实配置**。这不是推测，Noel 量到了写入：
`Preferences`、`session.json`、`activity.db-wal`、`history.jsonl`、`runtime.json` 在 21:00:33–43 被改过，
而 `settings.json` 停在 11-17（那次没被动）。

`--user-data-dir=<dir>` 是 Chromium 的开关（缓存、cookie、会话存储），它**不改变**
`app.getPath('userData')`。用它隔离配置行不通，而且行不通的样子很像行不通：
目录真被建出来、里面真有文件，只是不含设置。**单独用它不算隔离。**

**机制**（已实现并提交：`src/main/user-data-override.ts` 决策，`src/main/index.ts` 在任何 store 构造之前应用）：

```
ASTER_USER_DATA=<dir>   → app.setPath('userData', <dir>)，必须在任何 store 构造之前执行
只在 !app.isPackaged 时生效：一个能被环境变量搬走数据目录的发布版，
等于谁启动它就能把历史/cookie/密钥指到别处
```

**曾经有两份实现，而且它们对同一个输入给出不同答案（已合并，保留作为判据）**：
```
env = "  C:\\tmp\\x  "
模块版   path = trimmed        ⇒ C:\\tmp\\x
内联版   检查 trim、赋值不 trim ⇒ 建出名字带空白的目录
⇒ 在"正常值"上两份完全一致，所以两边的测试都会绿 —— 这就是"重复能活下来"的原因
⇒ 合并发生在接线那一刻：内联块被删，规则只剩一份，模块的测试从此才真正保护线上行为
```

**为什么这条值得单独一节**：一个"验证"动作如果会改被验证对象的真实数据，
那么"验证通过"这件事本身就不可信——你无法区分
「功能是对的」和「功能读的是上一次验证留下的状态」。
更进一步：某些验证（换语言、改键位、清数据）**首次运行和第二运行结果不同**，
而用真实 profile 跑的第一次已经在 owner 的机器上发生过一次了。

### 安全的按法（任选，都要先记指纹）

```
① 备份—还原（最稳，不需要改代码）
   验证前：复制 %APPDATA%\aster 到 %TEMP%\aster-profile-<日期>\
           记录每个文件的 大小 + 最后写入时间（不必 hash，只需要"跑完是否变过"）
   验证后：对比；变了就说明这次动过真实数据，把变化列出来再判断是否是预期
② 换一个 Windows 账户 / 虚拟机跑（隔离最彻底，成本最高）
③ ASTER_USER_DATA 环境变量（**已实现并提交**：`src/main/user-data-override.ts` 决策，`src/main/index.ts` 在任何
   store 构造之前应用；未打包才生效，且目标目录不存在时先创建——不建目录它会静悄悄回到真实 profile）
   ASTER_USER_DATA=%TEMP%\aster-iso 启动 ⇒ 所有存储落在那里面
```

**隔离是否真的生效：三条都要成立，缺一条就不算**
```
① 启动前记录 %APPDATA%\aster 每个文件的 (名字, 大小, mtime)
② 跑一次真窗口操作，退出后再记录一次 ⇒ **零变化**
③ 同时 %TEMP%\aster-iso 里出现 settings.json / session.json / history.jsonl
⇒ 只有 ② 没有 ③：说明根本没启动成功，不是"隔离住了"
⇒ 只有 ③ 没有 ②：说明两份都被写，override 只生效了一部分（比不隔离更难发现）
```

**判据（写到能用的程度）**：验证报告里除了"看到了什么"，还要有一行
`真实配置是否被改动：是/否（依据：___ 个文件的大小与时间戳对比）`。
没有这一行，"通过"只说明这一次跑的时候看起来对，不说明下次还对。

**已发生过的实例**：A3 的回落日志是**一次真机验证**用**真实 settings.json** 撞出来的
（`[settings] …: repaired 1: appearance`）——这条日志本身是有价值的发现，
但它同时说明那次运行**改写了 owner 的真实配置**（被修的那一份）。
这不是错误操作，是当时没人知道 `--user-data-dir` 管不到这里。


## L. 技能录制：页面动作能不能记下来

> 最后验证 **lane-skills-parity @ 8caa263**（Aster_dev，2026-12-08）· 结论：**通过（链路）· 部分（步骤类型）**

```
按  起一次录制 → 在一个 http(s) 页面上点一下 / 填一个字段 / 勾一个框
看  步骤列表里除了 go（导航）以外，至少出现一条 click / fill / check
没  见下面"什么算没发生"
```

**应该看到**
```
· 步骤列表里除了 go（导航）以外，至少出现一条 click / fill / check
· 该步骤写的是控件的标识（tag / id / name / role / 可见的标签文字），不是页面正文
· 密码框只记「在这里输入过」，不记内容
```

**什么算没发生**
```
· 只有 go ⇒ 捕获脚本没装到页面，或装上了但它的事件出口（preload 的 relay）没挂
· 一条都没有、且 innerWidth 是 0 ⇒ 页面视图没挂载，这不是录制的锅，记"环境未验"
· 页面是 file:// ⇒ 设计如此：捕获脚本只对 http(s) 安装（browser-manager.ts 的 installRecordingCapture）
· 点了有反应、但步骤里控件名是空的 ⇒ 元素没有可读的 id/label，属"能记但记不准"，值得报
· 输入过但没见到 fill ⇒ 先看有没有 blur / change；没有就不是缺陷
```

**那一次按下去到底看到了什么**（Aster_dev，2026-12-08）

```
起法    electron . （Aster 工作树）· ASTER_USER_DATA=%TEMP%aster-ad-probe
页面    本地 http://127.0.0.1:8765/，含 input#name、input#agree[type=checkbox]、button#go
动作    起录制 → 新建标签 → CDP 派发鼠标点击 → 输入文字 → 点复选框 → 停止
读数    steps = [ {"action":"go","url":"…8765/"},
                  {"action":"check","target":{"tag":"input","id":"agree","role":"checkbox","label":"Agree"},"checked":true} ]
⇒ 非导航步骤出现了，且带完整 target；check 的事件通过了 isTrusted 判定（合成 click 会被代码挡掉）
⇒ 链路四段（页面脚本 → postMessage → preload relay → IPC → recorder）端到端是通的
```

**没覆盖到的部分，及原因**（不要读成"坏了"）

```
· 没见到 click  ·  没见到 fill
  原因 那一次新建标签的页面视口也是 0×0，getBoundingClientRect 全 0，
       坐标点击等于盲打，落到了复选框上；fill 需要在字段上 blur 才触发 change，那一轮没有 blur
  ⇒ 这是"我的输入没瞄准"，不是"捕获失效"
```

**环境记录（2026-12-08，给后来人，不当作产品结论）**
```
两次运行的两个事实：
  Aster_test 那次（外壳侧起窗 + 远程调试端口）
    新建标签的页面视图 innerWidth/innerHeight = 0、visibilityState = "hidden"、elementFromPoint = null
    坐标输入**没有到达页面**（同一次渲染进程内 el.click() 能收到，CDP 坐标点击收不到）
    三种建标签入口（tabs.create / tabs.activate / UI「新标签页」）结果一样
  Aster_dev 那次（electron . 直接起窗）
    事件**到达了页面**（check 被记下且带完整 target），但那个新标签的 rect 同样是 0，属盲打命中
⇒ 两次的差别在"事件到没到页面"，**不在视口是不是 0**（两边都是 0）
⇒ 为什么不同起窗方式会有这个差别，**没有对照实验，不作结论**

该查的地方（已确认的唯一入口，不是猜的）：
  contentBounds 只有 setContentBounds 一个写入口，它的唯一调用方是渲染进程发的
  aster:layout:setContentBounds（App.tsx / little.tsx）；外壳没走到这一步时 contentBounds 为 null，
  activate() 里的 `if (this.contentBounds) applyBounds(...)` 直接跳过，视图从没被 setBounds
```

## M. 侧栏工具栏：钉的按钮能不能跨重启

> 最后验证 **主仓 `7df8860` 重建的 `out/`**（Aster_test，2026-12-09）复读：**默认 / 钉+重启 两格**
> 其余三格（全拔光 / 坏文件 / 写必失败）读的是 **lane `00ccf27`** 的构建
> 结论：**通过（五格）· 拖拽排序未验**

```
按  点 + 钉一颗「新窗口」→ 关掉整个应用 → 重开
看  那颗按钮还在，位置没变；旁边那颗「设置」还在它原来那一位
没  见下面"什么算没发生"
```

**应该看到**
```
· 默认（全新 profile）  栏上是 技能 · 历史 · │ · 设置 · +，磁盘上**没有** toolbar.json
                        —— 打开一次不动手不写文件，否则"没配过"会变成"配了默认值"，以后改默认对这个人就不生效
· 钉一颗 + 真重启       钉子在、顺序对；toolbar.json = {"version":1,"ids":["settings:open","window:new"]}
· 全拔光 + 重启         [] 跨重启仍然是 []（**空列表是用户的选择，不是"没配过"**）
· 坏文件               回默认；生成一份 toolbar.json.corrupt，内容是那串坏字节；第 2、3 次启动不再生成第二份
· 写必失败             把 toolbar.json 换成同名目录 ⇒ 按钮先出现、随后退回原样，并出现「工具栏没存上，已恢复到改动前」
```

**什么算没发生**
```
· 重开回到默认 ⇒ 写盘没发生，或读的地方还在用 useState
· 全拔光后重开又出现「设置」 ⇒ missing 与 [] 被同一条兜底吃掉了（这是本组最容易做回去的一条）
· 每次启动多一份 toolbar.json.corrupt ⇒ 副本用了时间戳命名，而不是固定名 keep-first
· 写失败但按钮留在栏上 ⇒ 乐观更新没有回退；此时磁盘与界面已经不一致，重启会"自己消失"
· 写失败后重开那颗钉子**在** ⇒ 更糟：说明写入并没有真的失败，或失败被吞掉了
```

**合并后的主仓产物也读了一遍**（Aster_test，2026-12-09，`D:/work/aster @ 7df8860`）

```
产物  out/renderer/index.html 4f790466 → assets/index-C7kH_mXD.js（就是业主下次启动的那份）
默认  技能 · 历史 · │ · 设置 · +，且不碰不产生文件
钉+重启  新标签页 → {version:1,ids:[settings:open,tabs:create]} → 重开顺序与文件都对
⇒ "合并进去的源码是对的"和"业主下次启动的产物是对的"，现在是两句都读过的话
```

**这一格的边界，别读大**：她在主仓这份产物上读的是**两格**（默认、钉+重启）；全拔光 / 坏文件 / 写必失败
三格的证据在 lane `00ccf27` 那份构建上。写成"主仓五格全验"会把证据强度抬一档——这正是这一节要防的那类写法。

lane 那份是她自己的构建，和主仓这份不是同一个包（preload 她读到 `7fc00770`、主仓 `3264be64`）：
差别来自 junction 构建把绝对路径写进了保留的模块注释，不是代码差异——**md5 只在同一种构建方式之间可比**。

**未验的一条（不要读成"坏了"）**
```
拖拽排序（reorder 的唯一调用方）
  原因  HTML5 拖放的合成输入在 CDP 下不稳，Aster_test 那一轮没有读这一格；单测覆盖了排序规则本身
  失败形态是**可见的**：排序写失败同样走 toast + 退回原样，不会静默坏
  ⇒ 所以它是"没读"，不是"可能坏了没人知道"；要不要为它单开一次窗口，由看到这条的人决定
```

**双窗口不广播（不在本组）**
```
A 窗改钉子，B 窗不刷新：读只在挂载时做一次。要修得新增一条 aster:toolbar 事件通道并定"谁赢"的规则，
形状与"重启后还在"不同，已按 backlog 记，不计入本组结论
```

## N. 屏级证据：设置 / 命令面板"屏幕上有没有空帧"（未验）

> 最后验证 **无** —— 改后没有任何人在真前台窗口里拍下过这一格；改前业主目击过旧现象（本卡起因）· 结论：**改后未知**

```
按  在真前台窗口里点一次设置（冷启动后第一次，以及同进程第二次）
看  从点下去到设置完全不透明，屏幕上没有任何一帧是"页面已藏 + 设置还没盖住"的空矩形
没  抓到空帧 ⇒ 正是这条要治的现象，把那一帧的宽度报出来
```

**为什么还是未知**（Aster_test，2026-12-10，`main 61135ac` 自建构建）

- DOM 那侧已经过了：不透明帧 3/3 早于藏页（差 15 / 37 / 18ms）、藏页后 `product<0.9` 的帧 0/0/0、关闭期间空帧 0。
- 屏级两种抓法都读不到页面视图：PrintWindow（`scratch/frames-stats.ps1`）与 CopyFromScreen（`scratch/frames-region.ps1`）
  在"页面视图 `visible:true`、`getURL()` 正确、窗口 focused"时，读到的都是 `mean=244 / std=3.9` 的一片白；
  换成深红四宫格测试页也一样白。
- 原因：隔离实例里页面 target 的 `document.visibilityState` 从头就是 `hidden`
  （`browser-manager.ts:787-801` 的标签视图 `webPreferences` 没有 `backgroundThrottling:false`），
  那个视图从未被合成过 ⇒ 与"抓屏全白"是同一个原因，两份证据互相印证。
- 自洽性（别读反）：这里量的设置浮层在**外壳**里，外壳是可见窗口 ⇒ 它的 rAF 没被限流，16ms 粒度与帧数可信；
  被限流的是那个 hidden 的页面，不是承载浮层的窗口。

**将来怎么补**：业主真前台目视；或用真显示会话 / 带 GPU 起的实例 —— 但必须**先证明页面 target 的
`visibilityState === 'visible'`**，再谈像素，否则又是一次"拍到了白但以为空帧"。

**不要读成**："测过，没空帧"。屏级这格至今**一次都没被拍到**。

## O. 标签归属：#49 之后两条产品路径仍未被读到

> 最后验证 **无** —— 两条都没有人在真窗口里走到过；只说单测覆盖了分支 · 结论：**未知**

### O-1 "交还"到已死的来路

```
按  先让用户接管一个 agent 标签（这时 agentOwned 仍是 true、openedBy 是那次会话），
    再让那个会话在**不经过 chatDelete 对账**的情况下消失（例如从外部删掉 chats/<id>.json），
    然后点侧栏的"交还"（或直调 tabs.handBack）
看  拒绝文案是 "The agent that opened this tab is no longer available; it cannot be handed back."
没  2026-12-10 的读数（#49，lane `6aadacf` → main `7d1f20f`）里，两条手写死来路
    （owner=user + openedBy=chat:gone、以及 agent=true 的同型）都在**第一道闸**就停了：
    "Only a tab the agent opened can be handed back to it."（agentOwned 已被启动对账清成 false）
    ⇒ 第二道闸的文案在产品路径上**一次都没出现过**
将来怎么补  按上面三步造；每一步先读 agentOwned 再继续，否则会把"第一道闸"读成"第二道闸"
不要读成  "死来路已被拒绝" —— 被拒绝的是"这不是 agent 开的标签"，不是"开它的人已经不在了"
```

### O-2 本进程 `agent:<pid>` 的活标签（可能根本不可达）

```
按  在 owner 是 `agent:<本进程 pid>` 的标签存在时正常退出、再启动
看  它应保持 agentOwned=true（活集里有本进程身份）；对照：`agent:<旧 pid>` 仍然转 user
没  这一轮只造了 `agent:1` 的孤儿格，没有造"本进程 pid"的活格：pid 启动前不可知，
    而且今天 `browserCall` 只在 `chat === null` 时才用 `ownerForAgent(process.pid)`，
    configure 一上来就 `chat = chats.latest() ?? chats.create()` ⇒ 产品路径上可能**永远走不到**这个兜底
为什么未知  6aadacf 的 A/B 读数里没有这一格；单测里的 `agent:4242` 是手写值，不是本进程
将来怎么补  若能造：启动 → 无 chat 的调用路径 open_tab → 读 session 记下 pid → 退出 → 重启 → 读 agentOwned；
            若造不出：把这条改成"兜底路径不可达"，别留着像一条待验的功能
不要读成  "活 agent:<pid> 已验"
```

**为什么两条都留着而不是删掉**：它们都是"闸存在但产品路径没走到"的形态。
删掉会让下一个人以为这两条已经被读过；写成"通过"更糟——它会把"分支有单测"冒充成"路径有读数"。

## P. 只有私密窗口时，agent 的标签落在哪（读过）

> 最后验证 **product tree 58aaed1**（Test，2026-12-09）· 结论：**通过**（"私密窗口不产生 agent 私密标签"这句）

```
按  开一个普通窗口 → 从它的页面 target 里调 `window.aster.tabs.createPrivate()` 开私密窗口
    → 用 `window.aster.window.close()` 关掉普通窗口（**不是 taskkill**：后者会连带别的状态）
    → 只剩私密窗口，这时窗口里**没有面板**（App.tsx:125 / :282 主动不挂）
    → 从普通窗口的页面 target 里调 bridge（`window.aster.agent.prompt({…TOOL:open_tab…})`）让 agent open_tab（https://example.com/）
看  窗口 1 → 2：新开的是**普通**窗口（private=false），agent 标签是它里面的 tab 4
    （example.com · agent=true · agentOwned=true · group="#45 read"）；私密窗口里原来那个 tab 2 没被动过，仍 private=true
    read_tab {4} → done，返回 "Example Domain" 正文；screenshot_tab {4} → done，返回 data:image/png;base64,iVBOR…
没  2026-12-09 夜里在 58aaed1 上读：三件都对得上（窗口 2 个：regular[tab 3, tab 4] / private[tab 2]）
为什么重要  #45 的 guard（"私密窗口永远收不到 agent 标签"）今天在产品路径上**走不到**：
    三处调用都经 router，而 router 的 regular() 不含 private ⇒ 它停在"防御不变量"，不是"修了一个用户可见的 bug"
将来怎么补  若 guard 的入口变了（例如出现绕过 router 的调用），先按上面重读这一格，再判断 guard 是否变得可达
不要读成  "私密窗口里 agent 不能被调用" —— 经 bridge 能调；但面板不存在（App.tsx:125 / :282），
    所以产品路径上**没有人能从这个窗口发起一轮**，那一次 open_tab 只会是在页面 target 里调 bridge 的人发起的
```

**读法上的两条坑**（下次读同类格会再遇到）：

```
1 入口名：`window.aster.tabs.createPrivate()` 才是开私密窗口的入口，`newPrivate` 不存在
2 判"落在哪个窗口"：页面标签的 target 里**没有** `window.aster`；
  要枚举 window shell（url 含 `out/renderer/index.html`）再读它的 `window.aster.window.kind()` 与 `tabs.list()`
```

## Q. 私密标签的 reference chip：要两轮才读得到（读过）

> 最后验证 **product tree 46322e1**（Test，2026-12-09）· 结论：**通过**（site 0 处 / 私密页 url 的 reference 0 处 / 控制那颗 chip 仍在）

```
按  普通窗口先开一个普通页 A，让草稿自己种上 A 的 chip
    → 用 bridge 造一个私密标签 B（`tabs.create({ url, private: true, active: true })`；renderer 里没有造这种标签的调用点）
    → **第一轮**：打字 + Enter。这一轮读不到 B —— 切换标签不会重种草稿，chip 还是 A 的
    → 等这一轮结束、新草稿出现，读 `.composer-context .context-title` 的 title：这时才是 B 的 url
    → **第二轮**：打字 + Enter
看  发送前 DOM 里的 chip = 私密页 url；发出去的请求体（假 provider 把 body 落盘）只有 `<active-tab id="N" />`，
    **没有** `<tab … url="…" />` 那条；`chats/<id>.json` 的 `references[].url` 里没有私密页、`site` 里也没有它的 host，
    而同一份文件里 A 那颗 chip 仍在
没  2026-12-09 23:3xZ 在 46322e1 上读：`site` {"127.0.0.1": 2}（一个字没变）· `references` 只有普通页 3 处 ·
    私密页 url 0 处 · 全文 `localhost` 0 次 · 请求体 `hasTabBlock=false`
为什么重要  "没漏"有两种：**压根没种** 和 **种了但被丢掉**。只读 chats 分不开这两句；
    先读 DOM 里的 chip 再读请求体，才能说成"用户眼看着它在、发出去没有"
将来怎么补  若 chip 的种植时机改了（例如切标签就重种），第一轮就能读到，这一节要按新时序重写
不要读成  "私密页不会被引用" —— chip 在草稿里**确实出现**（用户看得见）；被丢掉的是发出去的那条请求里的 reference
```

### Q-1 没有 `tabId` 的 reference（未验）

```
按  在私密页上手敲/粘贴一条没有 tabId 的引用（或任何让 reference 只剩 url 的路径）
看  它应当也不进请求、不落盘
没  2026-12-09 这一轮没有造：面板自动种的那颗永远带 tabId，手敲 url 的路径我一次都没走过
结论  **未知** —— 主进程只能按 tabId 判断私密，没有 tabId 时它无从判断；这是代码注释里写明的已知残余
不要读成  "没有这种情况" 或 "已覆盖"
```

## R. `.empty` 一个 class 表示两件事（记录，不修）

> 最后验证 **product tree 3ec9b622**（Test，2026-12-10）· 结论：**不是缺陷，是个会骗人的名字**

```
事实  历史页里 `.empty` 同时用在两处：
        <span class="favicon empty">   没有 favicon 的那条记录（圆角 4px，来自 --radius-sm）
        <div class="empty">            整个列表为空时的那张卡（圆角 12px，来自 --radius-lg）
      有记录时页面上**只有前者**；空态只在"搜索无命中"时出现
没  2026-12-10 夜里两支互不认识的探针都在同一个地方栽了：
      `querySelector('.empty')` 在有记录的页面上命中的是那颗 favicon，读回来 4px
      ⇒ 一个"空态卡片从 12 变 4"的假读数（真相是：那个元素不是空态卡片）
将来怎么补  要用就写 `div.empty` 或 `.empty:not(.favicon)`；真要做干净，把它改名成 `.empty-state`
            （改名不是这次的范围：它只是名字问题，样式本身两处都对）
不要读成  "空态圆角变了" —— 有记录时读到的 `.empty` 根本不是那张卡
```

**为什么值得记**：同一晚、两个独立实现、同一个坑 —— 那就不是谁手滑，是这个选择器本身在骗人。
工具里加的是保护（`present` 与 `null` 分开报），名字上的债留着，写在这里，别再让下一个人重新发现一次。

## S. 字号随设置（#46）：三条决定"这个读数是什么意思"的前提

> 最后验证 **product tree `f36ab841`**（Test，2026-12-10）· 结论：**通过** —— 六面 × 1 倍/1.2 倍、newtab 四格、浮层 13 不变；1 倍相位与上一轮逐值比对 236 个值，只有 `shell.href` 的树路径不同，font-size 差异 0

这三条不是"发现的问题"，是**读这批数之前必须知道的形状**。漏掉任何一条，读数会以三种不同的方式说错话。

```
① 空态原来的 16px 是**继承来的**，不是谁声明的
   历史 / 下载 / 活动 / 回忆 / 翻译 五面的 `.empty` 在 1 倍态都是 16px，
   但 `src/main` 里裸 `font-size: 16px` 一条都没有（今天的 16 只以 `calc(16px * var(--font-scale))` 出现）
   —— 那个 16 来自 UA 默认值。
   ⇒ 所以"空态在 1.2 倍仍是 16px"不是"忘了缩放"，是"没有可缩放的东西"：
     要缩放必须先把那个 16 写出来（`calc(16px * var(--font-scale))`）。
   ⇒ 附带一条：`bookmarks` 的 `.empty` 是 14px（`calc(14px * …)`），它**一直会缩放** ——
     它是这批读数里的控制格，不是例外。

② 六面能在一个干净 profile 上读完，前提正是空态也缩放
   活动 / 回忆 / 翻译 / 下载 / 历史 在空 profile 上没有记录，页面上只有空态卡片；
   空态不缩放时，这五面在 1.2 倍下**没有任何元素会变** ⇒ 那一格只能读成"没生效"。
   ⇒ 换一台机器复现时要先问：这个 profile 有记录吗？有记录的页面读到的是列表项，不是空态。
   ⇒ 同一个页面上 `.empty` 还挂在 `span.favicon.empty` 上（本文件 R 节），
     样本要写 `div.empty` / `p.empty`，不能写 `.empty`。

③ computed 值分不出"字面量"和"calc(×1)" ⇒ 探针要报"命中规则里有没有 var(--font-scale)"
   `getComputedStyle` 只回答"现在多大"：14px 可能是字面量 14，也可能是 `calc(14px × 1)`。
   前者不会跟着设置变，后者已经会了 —— 同一个数，两种事实。
   ⇒ 探针的每个样本要带一列"这条规则有没有 var(--font-scale)"（读规则原文或 `style` 上的声明），
     否则"已缩放 / 待补 / 没声明"三种状态在表里长得完全一样。
   ⇒ 同族：`font:` 简写也会设字号（本仓今天 6 处真的设了，全在浮层/注入件，豁免表逐个点名）。
```

**为什么值得记**：这三条各自都能让一次验证得出"没生效"或"生效了"的错误结论，而它们**都不体现在 computed 值里**。

## T. #46 留下的两笔（记录，未开卡）

> 最后验证 **product tree `f36ab841`**（Test，2026-12-10）· 结论：**已验的部分通过，两笔记录在此**

```
① "自带色板的内联页"数到第三份，但没有数"还有没有第四份"
   history → bookmarks → unknownInternalPage 都已经删掉自带的色板、改走 ${pageTokens(pageFontScale())}。
   闸有两处会先响：`node scripts/check-tokens.mjs` 扫 `src/main` 的内联 `<style>` 块（自带色板 = 未登记的 token），
   `tests/page-font-form.test.ts` 扫所有字号声明的形态。
   但"今天还有没有第四份候选页"这件事**没有人逐页数过** —— 没数过就不算通过。
   要数的话：`src/main/*.ts` 里每个返回整份 HTML 的模板，看它有没有自己的 `:root { --… }` 块。

② 空态的字号是**继承来的** 16px，谁都没选过它
   1 倍态下 activity / downloads / history / recall / translate 的 `.empty` 都是 16px，
   但这个 16 不是设计选的，是 UA 默认值（`bookmarks` 的 14px 才是人选过的）。
   今天为了让它缩放，把它写成了 `calc(16px * var(--font-scale))` —— 这是"把继承值写出来"，不是"选定了 16"。
   ⇒ 字号体系今天有 8 个基数（11/12/13/14/15/16/22/32），其中几个是历史堆积而非决策。
   ⇒ **要不要收敛成更少的基数，是另一张卡**；这张卡只保证"每个页面都在表里、且都跟着设置走"。
```

# U. 对比工具的四类判据：闸是命令，不是套件（2026-12-13）

> 最后验证 **lane `f00af75` 之后**（Susan）· 结论：**工具与五条洞对照全部可跑，但它们的入口仍是手工命令**

```
scripts/lib/state-diff.mts       四类判据：equivalent / normalised / sampling / uncertain / input-difference
                                 返回 { tabs, elementDiffs, equivalent, reasons }，reasons 是唯一的理由出口
scripts/lib/state-diff.selftest  6 条，一类一条
                                 node --experimental-strip-types scripts/lib/state-diff.selftest.mts
scripts/lib/state-diff.holes     5 条洞对照：F1 空集 / F2 双向遍历 / F3 兜底值 / F4 键序 / ② normalised 带理由
                                 node --experimental-strip-types scripts/lib/state-diff.holes.mts
```

**未进套件的开口 A**：这两条命令今天靠人记得跑。`tests/state-diff.test.ts` 走套件，但它只覆盖自测的同一组断言，五条洞对照**不在套件里**——谁改坏了 holes，套件仍然是绿的。

关掉它的判据：把 holes 的五条搬进 `tests/state-diff.test.ts`（或让测试 import 那份 `.mts` 并逐条断言），验收方式是**删掉任一洞对照，套件红**。在那之前，"四类判据成立"这句话只在这两条命令被跑过之后成立。

## V. 同一进程里两个真 BrowserManager 的 sources 隔离（未测）

未测　同一进程里两个真 `BrowserManager` 的 sources 是否互不可见。
形状　套件里 `new BrowserManager` 0 命中——`tests/closed-stack.test.ts` 自己写着"套件跑在没有 window 的地方"，造真实例要 window，所以这条今天测不到。
现有替代　`tests/sources.test.ts` 的工厂双实例（在 `a` 上设 binder ⇒ `b` 读出 null）+ 源码级断言（`src/main/sources.ts` 模块作用域不许出现 `let` / `var`，配正对照）。两条都**不等于**"真实例隔离"：前者测的是工厂，后者只挡一种写法。

为什么记在这里　这一格曾经只靠一句注释守着——`shortcutBinder` 的字段头上写着 "A single module-level one would attach another window's keys"，而把字段搬进模块级 `let` 的那一版，套件是**全绿**的，因为没有任何测试同时造两个实例。注释说对了，也没有拦住任何人。

关掉它的判据　在一个有 window 的环境里造两个 `BrowserManager`，改 B 的 sources，断言 A 的不变。
## W. C16 输入端：FIFO 里的原文，撤回或永远不开跑时摘不掉（已知限制）

未测　不是"没验"，是**已知做不到**：`AgentHost` 把"已 accepted 但还没开跑"的原文按 FIFO 存着
（`pendingUserTexts`），只由 `running` 事件提升队头，只有进程退出 / `error` 才整队清空。
下面两种形态都会让一条本不该出现在这一轮的原文，被后面的 `running` 提升成那一轮的原文。

触发条件（两种形态，同一个 FIFO）

```
① 撤回　　agent 正在跑 A 时用户发 B（B 进子进程队列）→ B 开跑前用户撤回 B → A 结束、用户再发 C
          ⇒ C 那一轮 act 拿到的 userMessage 可能是 B 的原文
② 永不开跑 已 accepted 但那一轮永远不开始：用户 stop（"停下来"不释放队列），
          或 sendNow 把排在后面的消息跳过 ⇒ 那条原文留在队里，被下一次 running 提升
```

后果　方向是 fail-open 的**溯源面**，不是泄漏：某一轮可能拿到用户自己更早说过的原文。
不会拿到别人的文本，不会拿到系统提示词或历史轮次——`params.text` 就是 composer 里那段字
（`ipc/agent.ts:99` 原样转 `request.text`，引用/附件走 `references`）。

为什么留着　`prompt` 的答复只有 `{accepted, queued}`，不带任何能与子进程 `state.queue[*].id` 配对的 id；
而队列入队事件**先于** accepted 答复到达，所以"按 `state.queue` 的 text 简单对齐"会让同一条原文进两次
FIFO（2026-12-13 试到这一步停下，#123）——下一个人不必再走这条死路。

没有上界（今天的约束，不是今天的风险）　`pendingUserTexts` 只 push，没有按轮次或长度截断，
清空只发生在进程退出与 `error`。今天的实际边界是"用户手动发送的次数"，一个人点不了几次，
所以不是当下的风险；但它是**用户原文在内存里停留多久**的问题：若将来出现批量发送、程序化发送，
或"重发上一条"，必须同时给它加上界（例如与 `state.queue.length` 取小，或只保留最近 N 条），
否则到那一天没有人会想到这一格。

这一格靠什么分辨先后（契约变了要重看）　清空绑定的是 `AgentState.revision`：比原文安装时刻旧的 `idle` 不采纳。
所以精度是"按状态先后"，不是"按轮 id"——子进程单线程、按状态顺序 `emit`（`src/agent/index.ts:2364` 每次
`emitState` 都 `++session.stateRevision`）时成立。若哪天子进程开始为**上一轮补发** `idle`（不是乱序到达，
而是真的在新一轮开跑之后再发一条旧的），`revision` 也分不出来，那时这条要重看。
另外，`revision === undefined` 时退回旧行为（收到 `idle` 就清）：那是给更老的子进程留的兼容分支，不是漏洞，
但读的人要知道它存在。

关掉它的判据　① 让 `prompt` 回一个可配对的 id（主进程发起、子进程原样回），或
② accepted 之后按队列表对齐，并加一个"刚 accepted、还没出现在队列里"的槽位。
两种都要有"撤回 / 永不开跑之后，act 拿到 undefined"的测试，且去掉修法时该测试变红；
上界那一格另要一条"发了 N 条、FIFO 不超过 N"的断言。

## X. `wakeForTab` 的返回值：出口建了，没人接（记录，未修）

未测　`wakeForTab`（原 `BrowserManager.applyWakeBudget`）返回“这一轮为腾出名额而睡下去的标签”，
但它的两个调用点（`createTab` 里 agent 标签建页前、`activateTab` 里切换前）**都把返回值丢掉**：
`if (record.shellPage === null) this.applyWakeBudget(id)`。所以“谁睡了”今天只有两行 `console`。

后果　不是 bug，是一句号不对货的注释：原文写着 “and say which ones slept”，而这句话只对日志成立。
拆 `#89` A 段时把它**原样搬过去**（同一份返回类型、同一批 console），因为搬家笔一旦改语义，
“红了”就同时意味着两件事——搬错了，还是语义变了——验数台就无法用“行为逐字节不变”独立判断。

关掉它的判据　二选一：**要么用起来，要么改成 `void` 并写明只报告到日志**。
① 让某个调用点真的用它（比如把睡下去的标签报给状态页/通知）；
② 把返回类型改成 `void`，注释里写明“只报告到日志”——它承认没有出口，比留着一个没人接的数组诚实。
两种都要保留 `tests/agent-wake-wiring.test.ts` 里“`wakeForTab(` 仍被类调用”的对照，否则改 `void` 之后
连“还在跑”都没有人看着。

与哪一条同族　这是**“出口建了没人接”的返回值版**。“有模块 ≠ 功能生效”是**调用不存在**；
这里是调用存在、返回值没人接——同一个坑的两种形状。

## Y. `window.includes(代码片段)` 这类 wiring 断言：注释就能满足它（**收口：23 个剥注释 + 1 个按行剥块 + 6 个按行过滤整行（安全方向，已点名）**）

形态　一个 wiring 测试读源文件、切出一个窗口、然后 `assert.ok(window.includes('这行代码'))`。窗口没剥注释时，
这条断言等价于"这段文字在文件里出现过"，不是"这行还在跑"。三种最普通的中间态都能满足它：

```
    // return tabIdOfWebContents(this.tabs, contentsId)     整行注释
    return null

    return null // return tabIdOfWebContents(…)             行尾注释
    return []

    {/* <FindBar /> */}                                    JSX 注释（.tsx 里的标准写法）
    （组件根本没有挂载）
```

三种写法对应三种修法，强弱不同，**写的时候先问这段代码"应该多长"，再选写法**：

```
includes(片段)              最弱：注释、字符串、别处同名都能顶替
codeOnly + includes         挡整行注释、整块注释、行尾注释；挡不住 JSX 注释
effectiveLines 恰好等于     最强，但只适用于"本来就应该恰好这么短"的东西：一行委托、一个挂载、一条 import
```

### 23 个文件：守什么、红在哪条上、用什么写法（每行都有读数）

表里"剥"一列是这一轮之后的状态。读数全部取自 lane `lane-89-guards`（base `8633964`），做法都是**在副本上改一行源码再跑这一个文件**，
不是读代码推断。

```
文件                          守的那一行（原文）                                 注释掉后红在的测试标题                          写法              剥
agent-wiring                  if (options.deferEmit !== true) markStopReason('user')  a stop ends the run, records why, and is not  codeOnly（floor 之后再剥）  是
                                                                                  published as an error
appearance-wiring             <SettingsPage />                                  the settings surface is mounted where a user    effectiveLines     是
                                                                                  can reach it
extensions-wiring             await runExtensionSetup()                          extension support starts on the browsing        codeOnly           是
                                                                                  session, before the saved tabs come back
find-bar-wiring               <FindBar />                                        the find bar is mounted where a user can reach  effectiveLines     是
                                                                                  it
history-list-wiring           deps.historyListRows(options).rows                 the list handler reads the imported file, and   codeOnly           是
                                                                                  the page draws the same rows
ipc-wiring                    ipcMain.handle('aster:history:list'                every channel the preload calls has a handler   codeOnly           是
internal-protocol-sessions    if (served.has(target)) return                     one installer registers both schemes, once per  codeOnly           是
                                                                                  session
page-hang-wiring              <PageHangPrompt />                                 the renderer draws the prompt and both buttons  effectiveLines     是
                                                                                  answer main
permission-presence-wiring    if (card.tabId !== undefined) this.applyPresence(…,  the single exit from a confirmation card        codeOnly           是
                                'input:answer')                                    answers the tab that was waiting on it
record-wiring                 this.installRecordingCapture(record, url)          every navigation while recording installs into  codeOnly           是
                                                                                  that page
remote-wiring                 ipcMain.handle('aster:remote:turnOn'               every remote channel is both invoked by the      codeOnly           是
                                                                                  preload and handled by main
schedule-wiring               window.aster.scheduled.list()                      the view reads window.aster.scheduled, with no  codeOnly           是
                                                                                  cast standing in for the missing member
shell-page-wiring             setSettingsOpen(false)                             the settings button closes the dialog before it codeOnly           是
                                                                                  opens the page
skill-recorder-wiring         recorder = new SkillRecorderSession()              main owns one session, the navigation sink      codeOnly           是
                                                                                  feeds it, and the channel serves it
spaces-wiring                 <SpacesBar />                                      both sidebar components are mounted in the shell effectiveLines    是
cpu-wiring                    ipcMain.handle('aster:cpu:watch'                   the handler registers an interval, and replaces  codeOnly          是
                                                                                  one before making a new one
application-menu              Menu.setApplicationMenu(                           the window installs the menu, and rows go out   codeOnly          是
                                                                                  on the event the renderer listens to
newtab-url                    const NEW_TAB_PATTERN = /^aster:\/\/newtab…        the new-tab predicate is defined as often as    codeOnly          是
                                                                                  the record says
presence-consumer             presence={presence[tab.id]}                        the tab row draws the state main reported,      codeOnly          是
                                                                                  not a second guess
shell-pages                   const shellPage = shellPageOf(url)                 main loads no document for a shell page and     codeOnly          是
                                                                                  keeps its view out of the window
page-style-tokens             export const PAGE_TOKENS = `                       the real token table has one scale            codeOnly          是
                                                                                  declaration, in the light :root
test-hooks                    if (process.env.ASTER_TEST_HOOKS === '1') {        the debug channel is registered only inside     codeOnly          是
                                                                                  the guarded block
webrequest-owners             target.webRequest.onBeforeRequest(                 C25: every webRequest event is registered by   codeOnly          是
                                                                                  exactly one module, and the scan sees all six
i18n-catalog（按行处理）      const s = '/*中文*/' 这种"长得像注释的字符串"       no converted file still contains bare Chinese   同文件内逐行、带引号感知  不适用
```

`i18n-catalog` 为什么是"按行处理"而不是 `codeOnly`：它按**行号**报告问题，而 `codeOnly` 是整文件的
（会丢掉注释行、让后面每个行号漂移）。它的规则也是刻意保持的——**行尾注释仍然算数**，宁可假红不可假绿。
所以只修了它里面那一处真正的洞：单行里去 `/* … */` 用的是正则，`const s = '/*中文*/'` 这种字符串会被整段剥掉。
读数（真文件里插入那一行）：改前 **10/0 绿**（没报出来），改后 **9/1 红**（`no converted file still contains bare Chinese`）。

### 这 4 个是怎么漏到第二轮的（扫描器的读取范围决定它看得见什么）

第一轮结束时报的是 16。这份是第二轮的补充，**它们四个在第一轮里没被看见**，原因不是同一个：

```
① 两条被输出截断
   grep -rn "const code = " tests/*.test.ts | head      ← 只看了前 10 行
   被截掉的是 presence-consumer:22 与 shell-pages:24（它们长得和已列的完全一样）
② 两条换了个写法，按名字扫不到
   application-menu.test.ts   function code(text: string): string {  ← 函数声明 + 换行，不是 const code =
   newtab-url.test.ts         const withoutComments = (text: string): string =>  ← 换个名字
```

正确的扫法按**表达式**扫，不按名字扫（命令原文，在仓库根、树 `cbb0dad` 上跑）：

```bash
git grep -n '\[\^:\]' -- tests src          # 会连 src 里两处不相干的 [^:] 一起命中，人工过一眼
```

命中 6 行：`src/main/proxy.ts:53`、`src/shared/extensions.ts:145`（都与本类无关）、以及上面四个文件。
**口径**：`[^:]` 是这个式子的特征片段（`(^|[^:])\/\/[^\n]*` 里的 `[^:]`）；扫 `tests/` 与 `src/` 全部文件，
不按文件名过滤，不截断输出。日期 2026-12-14，树 `cbb0dad`。

这 4 个与其余 16 个的差别只在**读的是什么**：它们不是 wiring 测试，是读 `src/` 真实文件的普通测试
（`browser-manager.ts` · `index.ts` · `App.tsx` · `chrome.tsx`），而那几个文件正是行中 `/*` 会把窗口剪短的地方。
它们的整行 `//` 本来就被旧式子挡住（读数：注释掉各自守的那行，改前也是红的），所以这次换掉它们得的不是「由绿变红」，
而是**不再有“剪短三十行”那个方向**——那个方向在 `codeOnly` 的用例里已经钉住了（`/[^/*]/` 与 `'://*.'`）。

`effectiveLines` 用在哪、不用在哪：

```
用    挂载、import、一行委托 —— 答案本来就应该是"恰好这一行"
不用  长方法体（capturePage、createStream 那种）、handlerCorpus、多行链 —— 那里只能用 codeOnly + includes
```

### `codeOnly` 的三条规则，以及它们各自的读数

```
① 块注释只在行首开（跨行配对）
    行中 /* 一律不碰：anchor.search(/[^/*]/)（src/main/adblock.ts:139）与 const marker = '://*.'（src/agent/
    external-permissions.ts:151）。旧实现按任意位置配对，这两行各自吞掉三十行真代码 —— 而窗口变短是**没有读数的坏法**：
    短窗口上的 assert.equal(x, false) 会通过。
② 整行 // 去掉
③ 行尾 // 去掉，但只在引号外，且前一个字符不是反斜杠
    'aster://newtab' 是字符串；replace(/^\//, '') 里那两个斜杠是一个转义 + 正则的分隔符，切在那里整行剩 `/^\`。
    口径（量它的树 8633964）：src/ 与 scripts/ 的 .ts/.tsx/.mts，跳过 *.test.ts，跳过整行 // 与块注释行，
    每行只看第一个引号外的 //：会被切的行 107 · 其中是 \/ + / 的 49 · 正常行尾注释 58
```

单测在 `tests/source-window.test.ts`，七个用例各对应上面一条：整行注释去掉 / 行尾注释去掉 / `aster://newtab` 原样 /
`replace(/^\//, '')` 原样 / 跨行块注释整块去掉 / `/[^/*]/` 原样 / `'://*.'` 原样。**三条真用例是先摆上去的**，
`codeOnly` 是照着它们改的，不是反过来。

`codeOnly` 不处理 JSX 注释（`{/* … */}`），这是故意的：它既不是 `//` 也不是行首 `/*`。挂载类断言因此走 `effectiveLines`。

### 判据与纪律

- **一条读数的形状**：真调用在 ⇒ 绿；把表里那一行注释掉 ⇒ 红，并且**红在表里写的那条测试上**。
  近邻对照：同一文件里另改一行（不是表里守的那行）⇒ 必须仍绿。否则"注释掉就红"和"这个测试对任何编辑都红"分不开。
- **不许放宽收绿**：剥注释之后若有断言变红，那是"原来靠注释里的文字通过"的发现，单独报，不许把断言改松。
  这一轮真的遇到一次：`agent-wiring` 把 `codeOnly` 加在 `read()` 上时，`bodyOf` 的下限从 1,500 掉到 971 而红——
  那张下限是按"带注释的原文"量的，所以改法是**下限留在原文上、剥注释在下限之后**，不是把 1,500 调小。
- **规矩（新增）**：新写的 wiring 断言**从一开始**就用 `codeOnly` / `effectiveLines`；
  "文件里有个剥注释函数"**不能**作为"这条断言已经安全"的证据——只有"注释掉它守的行 ⇒ 红"的读数能。
  这一轮就是这条的实例：4 个"已经有 `code()`"的文件里，`find-bar` 的挂载检查读的是原文，`page-hang` 能红是
  因为旧正则把 JSX 注释也吞了——都不是"已经有了牙"。

## 记录规则

```
每组顶部那行「最后验证」是**唯一**能回答"这组的证据有多旧"的地方：
  最后验证 <版本>（<谁>）· 结论：通过 / 未通过 / 未知
没按过的写「无 —— 从没有人在真窗口按过 · 结论：未知」，不要留空、不要写"待验证"

验过的一条，把这个小节改成「✅ 已验证 + 日期 + 你按的时候看到的一句话」
验出问题的，不要删这段：在下面加一行「❌ 现象：…」并告诉我，我按现象定位
没按的保持原样，不要写成"看起来没问题"——没按就是没按
```

**为什么顶部那行值得单独存在**：七组都写"待验证"时，它们长得一样，于是没人能区分「从没验过」「验过但版本太旧」「验了但没记录」——**这三件事的代价不同，而一样的灰色把它们拉平成同一件**。

### 收口的判据，以及能找变体的扫描命令

判据（PM 2026-12-14 定，此后按它扫，不再卡在这张卡上）：

```
一个测试从磁盘读 TS/TSX 源码并剥注释 ⇒ 必须用共享 codeOnly；
只读 CSS 的、或按行处理且已写明理由的 ⇒ 不算违规，但要在本节点名 + 写理由。
"文件里有个剥注释函数" 不能作为证据；只有"注释掉它守的那行 ⇒ 红"的读数能。
```

三条命令，都在仓库根跑，**不截断、不按文件名过滤**：

```bash
git grep -nF '/\*[\s\S]' -- tests                                  # 所有"剥块注释"的写法
git grep -nF 'replace(/\/\*' -- tests src                          # 只认 replace(...) 那一种入口
git grep -nE "(indexOf|split|startsWith|includes)\([[:space:]]*'(/\*|\*/|//)'" -- tests   # 按行过滤整行的写法
```

**一条永远回答"干净"的命令比没有命令更坏**：本节先前写的是 `git grep -nE 'replace\(/\*/'`，而 ERE 里 `\*` 是字面星号，
真正要找的是 `replace(/\/\*`（多一个反斜杠）——那条命令不管仓里有几份都印 0，于是"0 命中"被当成了"扫过了"。
这跟本节治的是同一种病，只是仪器换成了 grep。命令贴进文档之前，先确认它在**已知有命中的树上**确实印得出东西。

在 `ff1b741` 上第一条命中 14 处，按**输入是什么**分类：

```
CSS（合法：CSS 没有 // 行注释，/* */ 出现在哪都对）  ink-surface-matrix ×4 · motion ×2 · page-layers ·
                                                  panel-layout · style-ladder · skills-actions      共 10
TS/TSX 源码 + 剥注释                             page-style-tokens · test-hooks · webrequest-owners  共 3  → 已换成 codeOnly
行级、只剥块注释一条线                            i18n-catalog                                      共 1  → 按行处理，已点名
```

收口后第一条只剩上面那 10 处 CSS（第二条同样是这 10 处，第三条 11 行里 6 行属于下面那一类）。
命中数会随文件增加而变，**数变了就按上面三条命令重跑并重新分类**，不要引用"23"这个数当结论。

### 第三类：按行过滤整行注释（安全方向，不用改，但必须点名）

```
clear-data:30 · ipc-handler-nulls:58 · module-scope-session:43 · page-identity-preload:77 ·
page-selection-noel:137 · private-window-prompt:101                      共 6 个（i18n-catalog 另算，见上）
```

它们逐行判断"这一行是不是整行注释"（`startsWith('//')` / `startsWith('*')` / `startsWith('/*')`），
**不剥行尾 `//`、也不会在行中开块**。所以它们的错误方向是**假红**（把注释里的字当成代码），不是假绿：
窗口不会因此变短，`assert.equal(x, false)` 也不会因此通过。方向安全 ⇒ 不改；点名是为了让"收口了多少个"能对上账——
按"23 个"去数会数到 29，然后以为漏了。

## Z. 像素层可用；不可用的是「抓 UI 窗口」这一路（2026-12-14 更正，`#143`）

**硬规矩（`#135`，2026-12-14）**：`scripts/panel-shot.mjs` 这一路（CDP `Page.captureScreenshot`）**不得用于任何"没变"的结论**。
它恒定返回同一张 `52b52c18…`，与 DOM 无关；把 380×858 的整块面板刷成纯红，两张图 sha256 逐字相同。
一条恒定的读数最像"稳定"，所以这一句写在最前面，不写在末尾。

**更正（2026-12-14 晚，`#143` 正对照）**：像素层**可用**。抓**标签页**那个 target 能拍到变化——
注入一个最上层的 200×200 纯红块，读回 **40,000 像素**（= 200×200×dpr²），bbox 从 0,0 起，sha 改变；
产品代码一个字没动。所以上下三条判别成立的范围是**抓 UI 窗口那一路**，不是整层。两个前提写在这里，
因为它们各自都足以让一条"同 sha ⇒ 没变"变成假结论：

```text
① target 一致   改的那份文档与拍的 target id 必须是同一个 —— 拍 UI 窗口看不到页面内容，反之亦然
                  任何"同 sha ⇒ 没变"的结论，先印 target id 与 frame url，再谈像素
② 首帧陷阱      冷启动后**隐藏视图**的第一次 captureScreenshot 会超时；先踢一帧或重试一次再取读数，
                  否则会把"第一次没拍到"读成"通道坏了"
```

选文档用 `/json` 端点（`scripts/panel-shot.mjs:86` 就是从这里取 target）：
`Invoke-RestMethod http://127.0.0.1:<debug port>/json | Select-Object id, type, url`，
把那个 id 与 frame url 连着 sha 一起记。
注：`#143` 的对照见 `scripts/red-control.mjs`（插入式正对照：最上层红块必须拍到 40000 = 200×200×dpr²，且注入是否落地与有没有拍到分开读回）与 `scripts/probe-targets.mjs`（逐个 target 印 id / url / 可见性 / rAF / PNG 与 JPEG 取图是否成功）。两份都在仓库里，带 `--port` 跑，不写死路径。

**同日的三条判别（`#135`，`main 7296770` · `ASTER_PANEL_FIXTURE=1`）**，把"为什么"收窄到一条：

```text
① 图      1440×920 · 18,021 B · sha256 52b52c18… · 220 种颜色 · alpha=0 的像素 0/1,324,800
          非 #f5f5f5 的区域 bbox = x 402..1037, y 368..555（636×188 的一块白底）—— 面板在 x 1052..1432，那里全是 #f5f5f5
② 节点    .agent-panel rect {1052,54,380,858} · visible · opacity 1 · 父 display grid；
          刷成红后 computed background 244,244,244 → 255,0,0，而图不变
③ target  /json 里 type=page 共 3 个，url 含 index.html 的**恰好 1 个** ⇒ 不是抓错 target
Page.bringToFront 之后仍然 52b52c18… ⇒ 也不是"窗口没在前面"
```

⇒ 排掉三个解释：不是差异太小、不是抓错 target、不是面板不在；这一帧里**有内容**（那块白底），但**不含这个 view**。

**2026-12-14 现量。** 起因是 `#95` 的 C2「截图逐格不变」：三套通道拍出来的图和界面对不上。

三条通道、同一台机器、三个不同构建/三个不同 profile：

```
CDP  Page.captureScreenshot（shell 页 target；visibilityState=visible、hasFocus=true、bringToFront）
     1440×920 · 13px 步长扫全图 **33 种颜色** · 采样的每个点都是 #f5f5f5（空白页）
     改 body/html 背景 #ff0000、面板 padding ±12/40px、面板背景 #00ff00、面板与 html 的 display 切换、
     html opacity 0.999、fromSurface:false、captureBeyondViewport:true ⇒ **哈希一律不变**
     唯一会变的一张操作：`document.body.innerHTML = '<h1>XXXX</h1>'`（52b52c18… → d3785e5d…）
     ⇒ 传输是通的，"当前页面"没有被合成进这张图
PrintWindow（scripts/capture-window.ps1，PW_RENDERFULLCONTENT）
     1456×928 · 面板 opacity 0.5 前后 **0 个像素不同**
主进程 webContents.capturePage()（dev-only，见下）
     1440×920 · 33 种颜色 · 与 CDP 那张同尺寸同体积（18,021 字节）
```

起窗方式也换过，不改结论：`ShowWindow(SW_RESTORE)+SetForegroundWindow`、`MoveWindow` 真改尺寸、
`--disable-features=CalculateNativeWinOcclusion`、`--disable-renderer-backgrounding`、
`--disable-backgrounding-occluded-windows`、`--disable-gpu --disable-gpu-compositing`。

**结论**：不是"布局没变"，是这台机器/这套起窗方式下**窗口的合成结果拿不到**。
凡是以截图为判据的验收，在这一点解决之前都只能退化为"逐字相同 + tsc + 套件"，并在这里记一条开口。

**2026-12-15 现量（正常构建，`#183`）。** 构建 `edb75de`、`npm run build`（不带 `ASTER_PANEL_FIXTURE`；产物里 `__asterPanelFixture` 出现 0 次），窗口两种姿态（最大化可见 / 1200×800 离屏）各量一遍。三条读数：

```text
① 节点  .agent-panel 计算背景 rgb(244,244,244) → rgb(255,0,0)，rect {x:1532,y:54,w:380,h:978}，
        display:flex / visibility:visible / opacity:1 / hasFocus:true，elementFromPoint 命中面板内部节点
② 图像  1920×1040 · 20,226 B · sha a2d6bc59… 前后逐字相同；面板 380×978 区域只有 #f5f5f5 一种颜色
③ 通道  同一 target 追加 200×200 fixed、z-index 最大的红块 ⇒ 40,000 像素（=200×200×dpr²，bbox 0,0..199,199），sha 变了
```

同一天把 `.workspace`、`.shell`、`body` 的背景也各自刷红，整张图仍不变；三个 target 里 `index.html` 唯一可拍（`aster://newtab/` 抓图超时、第三个 target 的 url 为空），`.agent-panel` 的父链 `ASIDE > MAIN.workspace > DIV.shell > DIV > BODY > HTML` 上没有 `webview` / `iframe`；`fromSurface:false` 得到整张单色，`captureBeyondViewport:true` 与默认逐字相同。最大化与离屏小窗两种姿态结论相同。

**结论（性质）。** 这不是"这台机器的 CDP 坏了"，是**这条抓法读到的 surface 只含被提升成合成层的东西**：新追加的 fixed + 最大 z-index 元素会被提升、能进帧；shell 正常流里的重绘（面板、workspace、body）不进。所以它对"UI 有没有变"没有判别力——renderer 那一轮的结论只走 DOM 与计算样式。

**与 `#149` 的关系。** fixture 构建下"像素层可用"仍然成立，但那时拍到的是**页面内的面板**（页面 target 自己的内容），不是产品里 shell 那一层合成。两条结论性质不同，不冲突，也不能互相引用当证据。

复活的判据（任何一条成立即说明通道活了）：拍一张图，**先断言图里有界面**。

三个参数的**形状**（工具待补，见 `#128`——今天 `scripts/` 里没有任何脚本读它们，写成"开关已存在"会让人照抄一条跑不起来的命令）：

```
--stride <n> · --min-colors <n> · --probe <n>
今日状态：`scripts/panel-shot.mjs` 只写 PNG，不数颜色；这三个参数在代码里零命中。

空帧基准，三个数各自量在哪一版：
  33 种颜色 / 8 个采样点全 #f5f5f5    scripts/panel-shot.mjs（0c9aad7）+ 逐点采样
  18,021 字节                        同一张图，与 CDP 那张同尺寸同体积
  0 像素差（1456×928）               scripts/capture-window.ps1，在 391203e 上现量
```

判据：颜色种类数 ≥ `--min-colors` **且** `--probe` 个采样点里至少一个不是 `#f5f5f5`，两个条件都印在输出里；
同一态再比差异时必须配一条负对照（同态两次逐字相同），否则“零差异”可能只是“每次都一样地空”。
只比哈希、不先证"图里有界面"的截图判据，永远会因为两张空白图相同而"通过"。

其余细节（四态、两条对照、缺席证明、五条边界）见 `docs/panel-fixture.md`——一份事实一个地方。

工具（dev-only，普通构建里不存在）：
`src/renderer/src/dev/panel-fixture.ts`（四态灌入）· `src/main/ipc/test-hooks.ts` 的 `schedulePanelCapture`
（`ASTER_PANEL_CAPTURE=<file>` 起窗即拍）· `scripts/check-fixture-absent.mjs`（两个方向证明它不在普通构建里）。
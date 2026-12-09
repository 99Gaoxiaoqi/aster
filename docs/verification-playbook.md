# 验证跑法与判据（我自己用过、量过的那一套）
## 1. 套件：并发数不是可选项
```
node scratch/run-suite.mjs <repoRoot> 3 <logPath>
```
- `npm test` 用的是 `node --test <249 个文件>`，默认并发 = CPU-1（这台机器 8 核 ⇒ 7~8 个子进程）
- 2026-12-08 10:1x 实测：默认并发下 **1246 tests / 1141 pass / 105 fail**，
  其中 **102 条 `exitCode 3221225794`（0xC0000142 STATUS_DLL_INIT_FAILED）= 子进程没起来**，不是断言失败
- 当时 16 GB 内存只剩 3.9 GB（几个 agent 运行时都在跑）；降到并发 3 后同一棵树 1915/1914/0/1
- 报数格式（PM 立的规矩）：`1914 pass / 0 fail / 1 skipped @ --test-concurrency=3, mem ~4.8G free`

## 2. 真窗口：三条都要成立，而且要有反证
```
① 启动前 / 跑完后各记一次 %APPDATA%\aster 每个文件的 (名字, 大小, mtime) → digest 必须相同
② 反证：故意不传 ASTER_USER_DATA 跑一次，指纹必须**变**（证明这个量法抓得住写真实配置）
③ 临时目录里必须出现 session.json / skill-schedules.json / skills/ / chats/ 等
```
- 脚本：`scratch/fingerprint-profile.ps1 -Out <json>`
- `--user-data-dir` **不管** `app.getPath('userData')`，只有 `ASTER_USER_DATA` 管；只在未打包时生效
- **反证真的发生过**：我第一次启动时环境变量没传进去（background 终端的 cmd 把 `set "X=..." && ...` 丢了），
  `%APPDATA%\aster` 从"不存在"变成 273 个文件。所以我这个账户下的真实配置是**我这次跑出来的**。

## 3. `out/` 可能是旧构建（最具欺骗性的一个坑）
我第一次开窗看到的技能页没有新区域，一度以为是 feature 没上线。真相：
```
out/renderer/assets/*.js   12-07 23:58  ← 旧
out/main/index.js          12-08 10:39  ← 由 electron-vite dev 重建过
⇒ 那一窗是"新主进程 + 旧渲染进程"
```
⇒ 任何窗口证据，第一句先说"out/ 是哪次 `npm run build` 出来的"；`grep -c <新 class> out/renderer/assets/index-*.js` 是最快的自证。

## 4. 怎么在真窗口里取"证据"（读不了图的人也能做）
- `scratch/cdp-eval.mjs <url片段> <表达式文件> <port>`：在渲染进程里跑 JS，返回 JSON
- 启动要带 `--remote-debugging-port=<port>`（脚本 `launch-*-cdp.ps1` 已带）
- 有用的一套量法：`getBoundingClientRect` + `getComputedStyle`
  - 文本框"一行高"：空 / 一行 / 四行 / 清空的 height 四个数
  - focus 环：聚焦前后 border-color 与 outline-style 的差
  - chip 透明：`backgroundColor` 是否 `rgba(0, 0, 0, 0)`
- 元素没渲染 ≠ 改坏了：没连模型时 `.composer-model` / `.recorder` 根本不存在，这时只能说"量不到"

## 5. 报数纪律（环上已立）
1. 只用 **sha** 标识树，不写 package.json 的 version
2. "没验"不许被后来的读数覆盖成"验过"；套件绿 ≠ 真窗口验过
3. 读数要能复算：带并发数、可用内存、工具版本、树路径
4. 归因错了要明说"我撤回"（我在 lane-translate 的 nexus lockfile 上犯过一次：量对、因果反了）

## 页面视图 0×0：坐标输入的空转（2026-12-08 学到）

当晚四次"点击/输入没有被录制下来"的负读数全部作废，原因不是产品，是**输入根本没有到达页面**：

```
量法  用 CDP Input.dispatchMouseEvent 按坐标点页面
真相  那个标签的页面视图 innerWidth/innerHeight = 0、visibilityState = "hidden"、
      elementFromPoint 返回 null ⇒ 点击落进 0×0 视图，页面一个事件都没收到
对照  同一次点击改用 el.click()，监听器立刻收到（isTrusted=false）⇒ 监听没问题，是坐标没落点
根因  外壳没有跑到发 layout 的那一步 ⇒ contentBounds 为 null ⇒ 视图从没被 setBounds
      三种入口都一样：tabs.create（IPC）/ tabs.activate / UI「新标签页」按钮
```

**规则：以后任何"按坐标点页面"的验证，第一句先读 `innerWidth`。**
0 就停，写"本机无法提供可用页面视口，未验"——不要往下按，也不要把它当成产品缺陷。

**这是同一晚第三次同型错误**（按钮 vs `<select>`、toast vs `.skills-button`、坐标点进 0×0 视图）：
共同点是"我的探针没量到"被写成了"产品没有"。固定动作：先报探针自己的坐标（在哪一层、用什么量、量到什么），再报结论。

## 因果不要超载（2026-12-08）

两个读数放在一起只能说它们**不同**，不能说**为什么**不同。
当晚例子：一次运行里事件到达了页面，另一次没到；两次的视口都是 0×0 ⇒ 能支持"差别在事件到没到页面"，
支持不了"差别在启动方式"（那需要一次对照实验：同一起窗法、同一页面、一次 rect 非 0）。

写进 backlog 的句子如果带着未验证的因果，下一个人会照着去调错参数。
**结论留白比写错因果安全**，尤其在"留给以后换机器补验"的小节里。

## 截图法必须先证明"目标在图上"（2026-12-08，PM 逮到的第四例）

我用 `CopyFromScreen(窗口 rect)` 拍了三张整窗图 + 像素差，想回答"原生 tooltip 弹没弹"。结论是
"0 像素变化"。PM 看图后指出：**三张图里根本没有地址栏和刷新按钮**（顶行 0..54 显示的是别的页面的
tab 条和搜索框）⇒ 我的"0 变化"既可能是"没弹"，也可能是"那一带没拍到"，**这个读数区分不了两者**。

```
规则  截图前先自证：把要判定的控件在图上指出来（坐标写进读数）
      「图上能看见 reload 的图标」这一句不成立，这张图就不是读数
范围  像素差只在"我限定的那块区域"里为 0 ⇒ 比较范围本身要写进读数（PM 同时看到 2/3 张图里
      侧栏悬停片更深，说明整窗确实有变化，只是不在我限定的带里）
可疑原因（未验证，不作结论）：窗口 rect 给的是逻辑坐标，屏幕取样可能要物理坐标（DPI 缩放），
      错位会把相邻窗口拍进来——这正是"码出来的图看起来是别的应用"的样子
```

**固定动作**：任何"看图说话"的需求，先交一张带自证的图（控件可见 + 坐标），再说结论；
做不到就写"未验（工具限制）"，不许写成"验过"或"没有"。

## 共用一台机：起窗/收窗纪律（2026-12-08，PM 给的）

```
起窗前  记现有 electron 的 pid 集合：Get-CimInstance Win32_Process -Filter "Name='electron.exe'" 的 ProcessId
收窗时  只关"我这次读数之后新出现的 pid"，**不要按进程名全杀**
认领    优先看命令行里 --user-data-dir：我的临时 profile 一眼可辨；owner 那个是真实 %APPDATA%\aster
读数    两次读数之间自洽（resize 前后各读一次 innerWidth）；不自洽的数作废、不进表
背景    这台机上 owner 会自己开窗亲验（1920×1040 那种"最大化后退出"就是他的手笔），
        所以"electron 突然没了"不等于异常，只等于"别人的窗口"
```

## 抓屏抓不到页面视图（2026-12-10 实测，重要）

在这个"隔离 profile + --remote-debugging-port"的起窗方式下，**页面那个 WebContentsView 根本不合成**：

```
页面 target 的 document.visibilityState 从头就是 hidden
  visibilitychange 在点击前 -1220 / -1528ms 就已经是 hidden（probe-l35-visibility.mjs）
页面视图 bounds 788×858 @ (256,54)、visible:true、webContents.getURL() 正确
  ⇒ 抓屏 region 仍是 mean=244 / std=3.9 的一片白（深红四宫格测试页也一样白）
PrintWindow（frames-stats.ps1）与 CopyFromScreen（frames-region.ps1）读到同一片白
```

所以：
- 与"PrintWindow 抓到旧帧"不是一回事——这里连那一层都没抓到，只拿到 DOM 合成层；
- **"屏幕上有没有空帧"这类格子在这个起窗方式下不可验**；能力范围内的是 DOM 那侧（不透明度序列 + 主进程 setVisible 时刻）；
- 抓屏脚本另有一坑：`SetForegroundWindow` 会被系统拒绝，拒绝后循环拍的是别的窗口（每帧数字一模一样，看起来像"什么都没画"）。
  `frames-region.ps1` 现在会校验 `GetForegroundWindow()==hwnd`，不成立直接返回 `NOT_FOREGROUND`，不产生数字。
- 顺带：起 chrome 页视图前要 `tabs.activate(id)`，否则拍到的还是 newtab；`tabs.create` 不切换。

## 判 "hover / 按下态" 的三件套（2026-12-10）

只读"样式没变"不能证明没有 hover —— 也可能是指针根本没落上去。三条一起读才算数：

```
① document.elementFromPoint(x, y) 命中该元素（或该元素的后代）
② element.matches(':hover') === true
③ getComputedStyle 前后一致（backgroundColor / color / transform）
```
- 阳性对照要对准"此刻真的在最上层"的元素：我先拿 `.tab` 做对照，但当时设置浮层开着，
  `elementFromPoint` 落到 `.overlay`，对照无效 —— 无效的对照**作废，不当证据**，也不能拿它反推结论。
- `Input.dispatchMouseEvent` 能给到 `:hover`；`el.dispatchEvent(new MouseEvent('mouseover'))` 给不到。
- 设置里的「字号」这类要看 `applyAppearance` 的调用点：**直接写 IPC 不会重画外壳**
  （settings.tsx:182 才调用 applyAppearance），所以"用 UI 改"和"用 bridge 写"是两个实验。

## 假 provider 的"发不发工具调用"要按最后一条消息的 role 判（2026-12-10）

```
错法  请求体里出现 tool 结果就不发 ⇒ 历史里第一次的结果会一直留着
      ⇒ 只发得出第一次，之后永远回文本；现象是"从第二格起一个工具行都没有"
      ⇒ 看起来像守卫/工具失效，其实是探针坏了（我今晚就这么误读了 12 格）
对法  messages.at(-1).role === 'user' 才发工具调用；最后一条是 tool 就回文本收尾
```
配套：假 provider 要打印**模型侧收到的 tool 回执原文**（`toolText`），
因为"拒绝文案有没有泄漏标题"这件事，用户界面只显示一行，模型侧才是完整文本。

## "我以为它命中了"：读数里带一条 `outerHTML` 前 80 字符（2026-12-10，PM 立的）

选择器写松和"产品真有问题"在读数上长得一模一样。今晚同一天里三次：

```
.field 在 pane 外（选择器抓到了别的 pane 的同类元素）
elementFromPoint 落在 .overlay（设置浮层盖着，我以为是标签行）
.empty 命中的是 <span class="favicon empty">（我据此写了"有记录却显示空状态"，撤回）
```

规则：凡是"在某个元素上量到 X"的结论，读数里带一条该元素 identity 的证据——
`outerHTML.slice(0, 80)`，或 `elementFromPoint(x,y).className`。没有这一条，"量到了"就只是"我的选择器回了一个元素"。

## 会话归属这类格子：三种读法必须可区分（2026-12-10，为 #41 准备）

```
① 重启后原会话读成功
   造：用**工具面**开标签（owner 才会写进去；用 tabs.create 造的是"没有 owner"，两件事）
   存：app.quit() 走正常保存；kill 进程 = 没保存，别拿它当"重启后丢了"
② 换会话读被拒
   需要**真的存在第二个会话标识**；造不出来就写"造不出"，不写"拒绝生效"
   读文案要读模型侧回执原文（界面只显示一行）
③ 老文件没有 owner 字段
   手写 session.json（tabs[0] 只有 {url}）⇒ ①不抛错 ②owner 视为 user ③今天 user 的标签 agent 能读
   ⇒ 只有这一格能排除"重启后读不到 = 本来就没这个字段"
```

## 兜底值恰好是个合法身份 ⇒ 两个主体合并成一个（2026-12-10，#41 里 PM 读出来的）

```
owner = chat?.id ?? 'agent'
没有 chat 的两次调用拿到同一个字面量 'agent' ⇒ 不是"报错"也不是"静默失败"，是**两个会话变成同一个主体**
同类形状：任何 `x ?? 'default'` / `?? 0` / `?? ''` 的兜底，只要兜底值本身能当合法 id 用，就有一模一样的效果
造格子时的用法：读"两个不同会话"之前，先断言**两个会话标识真的不同**（例如 chats 列表里两个不同 id），
  否则你量到的是"同一个主体自己跟自己"，看起来像"权限没生效"
```

## 待进仓的文档：先放主仓外、带 sha256（2026-12-10，PM 定的做法）

```
位置  D:\work\aster-docs-inbox\   ← 仓外目录，谁都能读，main 的 porcelain 不受影响
每份  文件名 + 字节数 + 行数 + sha256 + 是否 BOM + U+FFFD 计数
理由  文档不该为了"进仓"提前把 main 挪一格；一次 doc-only 提交 = 三条 cp + 一次 add + 一次提交
复核  提交前把三份 sha256 各再算一遍并贴出来——证明拷的是这三份，不是"差不多的一份"
```

## 判据是"同一串 sha256 在两处都出现过"（2026-12-10，PM 补的末行）

```
这一族的判据不是"文件在不在"，而是：主仓外的草稿 + 进仓后的文件 = 两次计算、同一个值
⇒ 只写"已拷入 docs/"的提交说明，等于让人相信作者的手，而不是相信一个数
```

配套一条自查：**三元组（字节数/行数/sha256）现算现贴，不引用自己上一条消息里的数。**
今晚我引用过旧值（11001 B / 160 行，实际已是 12995 B / 193 行），sha 对、大小不对 —— 这种"半对"最难发现，
因为它看起来像别人算错了。

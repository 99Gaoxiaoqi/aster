# Aster 全站 UI 走查 · 第 1 轮（区域 1、2）

- 任务：`#aster-dev:#40`（区域 1：侧栏 / 顶栏 / 标签页 / 工具栏；区域 2：设置全部页 / 首启向导 / 导入）
- 树：`D:/work/aster` · main @ `4c2caf1` · porcelain 0（本轮**只读**，未构建、未起窗）
- 时间：2026-12-09
- 方法：静态读码 + 既有门禁报告；**本轮没有一面是"看图说不好看"**，每条都带文件:行

## 判据（沿用 PM 给的三维）

1. **视觉**：字阶 / 间距 / 圆角 / 颜色是否走 token
2. **交互**：点击后有没有"什么都没发生"的窗口期、空状态、错误文案是否裸露
3. **一致性**：同一种控件在不同面是否长得一样

进清单的条件：能指到**既有规范**（token 表 / `docs/visual-review/README.md` 的记录决定 / 组件自己声明的用途），否则只作备注。

## 先报门禁读数（这一层的"底子"是干净的）

```
node scripts/check-tokens.mjs   0 violation(s) · 3315 declarations + 6 inline <style> blocks
node scripts/style-audit.mjs    type 3 kinds / 0 raw · spacing 6 kinds / 0 outliers
                                radius 4 steps / 0 outliers · shadow 14 decl / all token
                                colour 137 hex / 0 outside tokens
```

⇒ 视觉维度在 **styles.css 内部**没有系统性问题。下面的问题都不在这一层：它们在"样式之外"（文案、反馈、截断、默认值）。

---

## 区域 2（设置 / 向导 / 导入）

### 2-1【已撤回】"问题列表被截断到 6 条" —— 2026-12-10 03:10 真窗口推翻，改判见 2-6

```
原判   import-panel.tsx:284 previewProblems.slice(0, 6)，认为第 7 条起静默消失
推翻   造了 8 个 profile（Default 合法 + Profile 1..7 非法 JSON）跑真窗口：
       界面显示 7 行"没有可导入的内容"，`<li>` 数量 = **0**
       ⇒ problems 数组从来没被填过，slice(0,6) 今天到不了
⇒ 这条不能当缺陷；它守的是一个永远不会满的数组
```

```
位置   src/renderer/src/import-panel.tsx:284   {previewProblems.slice(0, 6).map(...)}
现象   预览阶段最多显示 6 条问题，第 7 条起直接消失，界面上没有任何"还有 N 条"
违反   import-panel.tsx:5-12 组件自己写的用途：
       "a single 'done' cannot tell 'nothing there' from 'cookies failed'" —— 它存在的理由就是
       把"什么都没导入到"和"cookie 失败了"分开；截断到 6 会把"12 个档案里 8 个读不出来"
       显示成"6 条问题"，正好把这条理由抹掉
为什么用户不顺
       一个人选了 3 个浏览器 × 2 个档案 = 6 个来源，每个来源一条问题就已经到上限；
       再多一条他就以为"问题就这些"，然后带着没导入的数据去用
建议   尾部加一行 "还有 N 条"（N = length - 6），或改成可展开的详情；计数必须和 slice 同源
```

### 2-6【新 · 2026-12-10 真窗口】"存在但读不出来"被显示成"没有可导入的内容"

```
位置   src/main/import/preview.ts:31        countBookmarks = parseBookmarks(text).bookmarks.length
       src/main/import/preview.ts:94-100    tryCount 只把抛出的异常记进 problems，返回 0 就静默略过
       src/renderer/src/import-panel.tsx:275 parts.length === 0 ⇒ t('import.previewNothing')
现象   8 个 profile 里 7 个 Bookmarks 是非法 JSON ⇒ 界面逐行显示"没有可导入的内容"，`<li>` = 0
违反   两处自家注释：browser-import.ts:45（找到但读不出必须区别于没装）
       preview.ts:80（不能读的类别必须进 problems，0 会让用户以为那里什么都没有）
根因   "文件存在但解析失败" 与 "文件里确实没有书签" 在 preview 层被压成同一个 0
建议   countBookmarks 返回 { count, problems }，把 parse 的 problems 汇进 preview；
       闸：不可解析的 profile ⇒ problems.length >= 1 且 counts 为空，且前端不出现 previewNothing
归属   已立 #48（PM 2026-12-09），与本条同源
```

### 2-2 导入的错误文案是主进程硬编码的中英混排，直接怼到界面上

```
位置   src/main/browser-import.ts:77     'the file is not valid JSON'
       src/main/browser-import.ts:82     'the file has no "roots" object'
       src/main/imported-history-store.ts:69   `读不出导入的历史记录：${(error as Error).message}`
       src/renderer/src/import-panel.tsx:138   `${dir}: ${problem}`      ← 原样拼进列表
       src/renderer/src/import-panel.tsx:285   <li>{problem}</li>        ← 原样显示
       src/renderer/src/import-panel.tsx:331   {entry.message}            ← 同样原样显示
现象   中文界面里出现「Default: the file is not valid JSON」；英文界面里出现中文的
       「读不出导入的历史记录：…」；异常路径还会把 `Error invoking remote method ...` 整段露出来
违反   项目 i18n 纪律：用户可见文案一律走 t()，zh/en 两份在 messages.ts；主进程的字符串
       从未进入那个表，所以两条语言各错一半
为什么用户不顺
       他要判断"要不要重试 / 要不要换一个浏览器"，而拿到的是半句英文 + 一个内部错误
建议   主进程改成返回**错误码 + 参数**（如 { code: 'bookmarks.notJson', detail }），
       renderer 用 t(`import.problem.${code}`) 翻译；无法归类的异常统一落到
       t('import.problem.unknown') 并在"详情"里保留原文（默认收起）
```

### 2-3 「预览」按下后没有任何进行中反馈，而「导入」有

```
位置   src/renderer/src/import-panel.tsx:246-262
       L261  导入按钮：      {busy === 'run' ? t('import.running') : t('import.runButton')}
       L253  预览按钮：      {t('import.previewButton')}          ← 永远这四个字，只有 disabled 变化
现象   点「预览」后按钮变灰但文字不变；读多个档案时可能持续数秒，用户看不出"点到了没有"
违反   同一面板内两条同类动作的反馈不一致；PM 判据里的"点击后有没有'什么都没发生'的窗口期"
为什么用户不顺
       变灰在浅色主题里很轻（--control-disabled），加上文字没变，最可能的反应是再点一次
       （此时已 disabled，于是更像"卡住了"）
建议   照 run 的写法加 t('import.previewing')（"正在预览…"），或至少在原位加一个
       与 run 同款的进行中文案；两边共用同一个模式，别再各写一套
```

### 2-4 `.field` 的默认控件高是 37px，与设置页记录在案的 36px 不一致（潜在 1px 跳动）

```
位置   src/renderer/src/styles.css:1388   .field input, .field select { height: 37px }
       src/renderer/src/styles.css:2957   .settings-pane .field > input/select { height: 36px }
       tests/row-units.test.ts:55         注释把它称作 "the 37px dialog default"
       docs/visual-review/README.md:57    "字段控件 32 → 36"
现象   同一个 `.field` 控件：在设置页里是 36，在 `.settings-pane` 之外是 37
违反   README 记录的决定（36）；row-units 的行单位注释也承认 37 是"对话框默认"
读数（本轮实测，不是推测）
       全仓 `className="field"` 共 **35 处、8 个文件**：
         agent-models-settings 2 · behaviour-settings 7 · clear-data-settings 1 · provider-settings 5
         remote-settings 9 · search-settings 2 · settings.tsx 7（全在 AppearancePane 内）· update-settings 2
       这 8 个组件**全部**作为 `PANES[].Pane` 渲染（settings.tsx:594 `<currentPane.Pane />` 在
       `.settings-pane` 内）⇒ **今天没有一处 `.field` 长在 pane 之外**，37px 这条默认值是死代码

为什么用户觉得不顺（即使今天不发作）
       它是一颗定时炸弹：任何一个新对话框、或把某块 pane 内容挪出 pane，都会得到 1px 不同的
       同一个控件。这种差异不会有人报 bug，只会让界面"说不清哪里不对"，而且新写的人会以为
       `.field` 就是 37、跟 README 的 36 打架
决定（PM 2026-12-09）：**删掉 37，让 `.field` 本身是 36**；`.settings-pane` 那两条覆盖只留 grid 位置。
不在当晚做——它排在 #41 之后，作为 UI 批次第一笔（理由：零行为变更却和正在动的树抢注意力）。

将来照这四条验（PM 定，我加了坐标）:

```
① 35 处 .field 的 input/select computed height 仍 = 36（读数，不是目视）
② rg 'height: 37px' src/renderer/src/styles.css → 0 命中
③ node scripts/check-tokens.mjs 不变：0 violation / **3312 declarations @ 61135ac**
   （注意：这个数字**必须带 sha**。同一条命令在 4c2caf1 上是 3315，在 28ba6b0 上又是另一个数；
     不带 sha 的基线，改完对不上时分不清是改坏了还是树动了）
④ 变异：把基础值改成 35 ⇒ ① 必须变 35
   （证明 ① 咬的是基础那条，不是 .settings-pane 那条覆盖）
```

补充一格（PM 核的）：`.field` 这个词没有第二个写法——带 field 的另外两个类是
`run-card-field` / `skills-market-field`，不存在"某个 .field 藏在 pane 外"的角落。

建议   把默认值改成 36，让 `.settings-pane` 那条覆盖变成不必要（可留作显式声明）；
       或者反过来：默认 37 保留，但把 README 与 row-units 注释一起改成 37 并写明理由
```

---

### 2-5 用户调「字号」，新标签页不受影响（与 #46 同源，但机制不同）

```
位置   src/renderer/src/settings.tsx:266-272   「字号」下拉 → write({ fontScale })（持久化，有消费者）
       src/renderer/src/apply-appearance.ts:158  root.style.setProperty('--font-scale', …)
       调用点只有三处，且都是外壳文档：App.tsx:50 · settings.tsx:146 · settings.tsx:182
       src/renderer/src/styles.css:45            :root { --font-scale: 1 }
       src/main/index.ts:3558                    新标签页读 newtab.html 并注入 newtab-data
       src/renderer/src/newtab-page.tsx           0 处 font-scale / fontScale
现象   设置成 120%，新标签页仍然是 100%
原因   新标签页是**独立文档**（sandboxed tab，无 preload；新增 bridge 会违背今天的架构）；
       `--font-scale` 由调用它的那一个 document 设定，独立文档只拿到 :root 的常量 1
违反   设置项必须有消费者；这里消费者存在，但作用域只覆盖外壳
建议   在 index.ts:3558 已有的 newtab-data 注入点顺带写入 scale；
       **不要给这个文档加 preload**（它今天是故意没有的，见 A2b 那条决定）
判据   外壳 1.2 / aster://history 1.2 / 新标签 1.2；改回 0.8 不重启再导航 ⇒ 0.8；
       未改构建上三者应为 1/1/1（反证）
最终范围（PM 2026-12-09 定，已并入 #46，此处留档）

```
随字号变（阅读面）  8 份生成页 · 历史页 · 新标签页
不参与（界面件）    4 份浮层（selection-card 1 处字号，其余 0）· agent-page-view（0 处）——**枚举式豁免**，
                   闸不能写成"没声明就红"，否则每天逼浮层声明它不用的 var，最后没人看这条闸
A 把值送进去       PAGE_TOKENS 按次读 settings.fontScale + 新标签页在 newtab-data 里带
B 让页面读它       6 份页面 + 历史页把字面量 font-size 改成 calc(Npx * var(--font-scale))
顺序               ① 先只做 B，量"全部仍是 1 倍"（同时证明 calc 写对、且没顺手改掉绝对大小）
                   ② 再做 A，量十个面都是 1.2
                   ③ 改回 0.8 不重启逐页导航 ⇒ 全部 0.8；未改构建上全部 1
验收陷阱           error / reader 今天**就是** calc，A 一落地它们立刻变
                   ⇒ 这两个是"已经对的对照格"，不是"修好了的证据"，读数里必须单独标注，
                     否则一页变了会被当成"全类都通了"
```
备注   与 #46（生成文档 8 个面 + 内联页无间距门禁）是**同一类根因**：设置写在单个 document 上，
       而产品有 9 个独立文档。修的时候两个入口要一起动，只修生成串会漏掉新标签页
```
## 区域 1（侧栏 / 顶栏 / 标签页 / 工具栏）

本轮在区域 1 **没有**找到能同时满足"用户可感知 + 违反既有规范"的条目，如实报告，不凑数。
已核过、结论是"不是问题"的几项：

```
tab 标题截断          有 hover 预览卡（chrome.tsx:124-140，320px 卡片带完整标题与 URL），不需要 title 属性
键盘焦点              全局 button/select/summary/a/[tabindex]:focus-visible 规则存在（styles.css:2728-2738）
图标按钮尺寸          上下文不同（agent 头 36 / 侧栏工具条 28 / 关闭键 22），无跨面同类不同尺寸
侧栏溢出              .sidebar-scroll overflow:auto + min-height:0，长列表不会把工具条顶出
字段无 class          书签编辑框等由父级后代选择器覆盖（styles.css:2258/2270），不存在原生控件泄漏
```

---

## 备注（不进修复队列，但值得知道）

```
B-1  行内 style 对象的数值不受任何阶梯门禁约束
     import-panel.tsx 28 处 · first-run.tsx 9 处
     check-tokens 扫 TS/TSX 但只查**颜色字面量**（scripts/check-tokens.mjs:770-790）
     style-audit 只解析 styles.css ⇒ 这两个文件里的 gap/padding/height 数值没有闸
     今天它们的值都在梯子上（4/8/12/16/24），所以没有用户可见问题；
     但这意味着"下次有人写 37"不会红。要收的话，最小做法是把这两个面搬进 class

B-2  【已知补丁 · 改动此区域时先看它】
     .tab-close:hover { color: var(--ink) !important; }  (styles.css:594)
     一个 !important 的存在说明这里的权重打不过某条规则；今天不痛，但等有人在这附近
     加第二条 hover 规则时它会先咬人（改不动的那条会让人以为规则没生效）。
     决定：**不修**（PM 2026-12-09 定）。动 `.tab-close` / tab hover / 主题色这三处之前，
     先确认这条 !important 是不是你要覆盖的那条，再决定改谁。
```

## 真窗口读数（2026-12-10 01:32–01:50 · 隔离实例 C:\aster-noel40 · CDP 9560）

```
读数头  location.href = file:///C:/aster-noel40/out/renderer/index.html
        ASTER_USER_DATA = %TEMP%\aster-noel-walk（预置 firstRunDone）
        树 = git archive 4cc1d13 + junction 主仓 node_modules + electron-vite build
```

### 2-5 已从"读代码"变成"读数"

```
真 UI 路径：设置 → select[aria-label="字号"] 设 120 → dispatch change
外壳  document.documentElement --font-scale = 1.2
存储  settings.read().fontScale = 1.2
新标签 reload aster://newtab/ 后同属性 = 1
⇒ 同一时刻、同一实例：外壳 1.2 / 新标签 1（控制组与被告同场）
反例留档：先用 IPC 直接 settings.write 时外壳 var 仍是 1 —— 因为 applyAppearance 只由 UI 那条
路径调用。那种写法不能当证据，所以重跑了一遍走真 select。
```

### 2-4 已证明"37 是活的，但今天没有一处用到"

```
.settings-pane .field > input/select   7 个控件全部 36px
现场 .field 总数 - .settings-pane 内数 = 0
对照：临时插入不入 pane 的 .field>input ⇒ 计算高度 37px（默认值确实生效）
```

### ① 预览按钮：2026-12-10 03:05 已测（下面这条"未验证"作废）

```
先验三行（这次先跑它们才往下量）：
  .settings-pane 存在 · radio 2 个（Edge/Chrome 被扫到）· 勾 8 个 profile 后预览按钮 disabled=false
读数：点击前「预览数量」→ 点击后同一帧「预览数量」→ 1.8s 后仍「预览数量」，宽度 78px 不变
      而 8 个 profile 的预览确实执行了（结果行出现）
⇒ 无进行中状态成立；样本小（本地文件 <2s），所以不报毫秒数，只报"文字与宽度全程不变"
上次为什么失败：我量的是通用页、且没进导入分区——把"这一页不在"读成了"按钮没反应"
```

### 环境坑（记下来，避免下次把它读成"构建坏了"）

```
在 %TEMP% 建树会踩 8.3 短名（C:\Users\GAOXIA~1\...）：
  electron-vite build 的 renderer 阶段报 RolldownError，fileName 里出现 "../../../../../GAOXIA~1/..."
同一棵树搬到 C:\aster-noel40（无 ~）后 8.9s 构建成功
⇒ 临时树要用短且不含波浪号的路径
```

## 仍未验证（截至 2026-12-10 01:50，逐条写清缺什么）

```
① 2-3 预览按钮无进行中反馈  源其实存在（本机 Edge/Chrome 的 Default\Bookmarks 都在）；
                           上轮失败是**我没打开导入面板**（量的是通用页）⇒ 下一轮按正确路径重做
                           **先验三行（缺一条就不要往下量）**：
                             document.querySelector('.settings-pane') 存在且标题为「导入」
                             .import 里的 radio 至少 1 个可选（源被扫到了）
                             预览按钮 disabled === false（否则量到的是"没源"不是"没反馈"）
                           只有三条都成立，"点击后按钮文字变不变"才有意义
                           —— 我上轮的错就是跳过了这三行，把"没打开这一页"读成了"按钮没反应"
② 2-1 问题列表截断          **夹具已备**：%TEMP%\noel-import-fixture（8 个文件 = 7 条问题）
                           Edge Default 合法(1 书签) + Profile 1..6 非法 JSON(6 条) + Chrome 无 roots(1 条)
                           起实例时把 LOCALAPPDATA 指过去即可（扫描读的是 worker 的 process.env，
                           import-worker.ts:127 → sources.ts:46），真实浏览器数据一个字节不碰
                           判据：显示 7 条 ⇒ 2-1 作废；只显示 6 条且无"还有 1 条" ⇒ 成立
③ 2-4 1px                  **已测**（pane 内 7 个控件 36px · 面板外 0 个 · 合成 .field 37px）
                           ⇒ 不再列为未验证
④ 区域 1 逐面点击           缺：计时敏感项，需在内存宽松时量（本轮空闲 3.3 GB、7 个 electron 进程）
                           ⇒ 只做了静态阅读
```

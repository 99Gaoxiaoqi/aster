# 视觉 token 专项：Arc 级视觉纪律（2026-12-05）

不引入组件库，深耕现有 token 层：固定字阶、间距 ladder、四档圆角、两层阴影、色彩密度收
敛。只动视觉（间距 / 字阶 / 层次 / 配色密度），DOM 结构与交互逻辑未改。

## before / after

`node scripts/style-metrics.mjs`（对照同一条规则；before 是本次改造前的 `styles.css`）：

| 指标 | before | after |
|---|---|---|
| 字阶 kinds | 6（12/13/15 + 3 个未缩放值） | **3**（12/13/15 × `--font-scale`）；未缩放 5 → **0** |
| 间距 kinds（padding/margin/gap 并集） | 13（2/4/6/8/9/10/12/16/24 + 4 个 em） | **5**（4/8/12/16/24；audit 含 `column-gap: 32` 为 6）；离群 4 档 → **0** |
| 间距 per property | gap 9 · padding 11 · margin 8 | gap 5 · padding 5 · margin 5 |
| 圆角色彩 kinds（style-metrics 只数字面量） | 7（2/4/6/8/10/12/999） | **2**（50% 与 999px 是形状；四档 token 见下） |
| 圆角离群（audit） | 3 档 / 47 处 | **0** |
| box-shadow 声明 | 12（11 个自定义偏移） | 15（**全部** `var(--shadow-soft)` / `var(--shadow-deep)`） |
| hex literals | 135（116 distinct） | 139（**120 distinct**；新增 `--header-surface` / `--control-track` / `--status-online` 的两模式值，阴影 ink 已收敛为一份） |
| `var()` 使用 | 1024（75 个 token 名） | 1061（78 个 token 名） |

`node scripts/style-audit.mjs`（本轮新增，把 `var()` 解析成实际长度再统计）：

| 维度 | before | after |
|---|---|---|
| type | 3 kinds，173 scaled / 5 raw | 3 kinds，**173 scaled / 0 raw** |
| spacing | 9 kinds，离群 2/6/9/10px，4 个 em | **6 kinds（4/8/12/16/24/32）**，离群 0，em 0 |
| radius | 8 kinds，离群 2/6/10px | **4 档 + 50% + 999px**，离群 0，pill 3 处 |
| shadow | 12 声明，8 deep + 3 soft + 1 inset | 15 声明，全部 token（+2 张卡片） |
| colour | 114 distinct | 114 distinct（阴影收敛为单一 `--shadow-ink`） |

## Token 决策

- **字阶**：`12 / 13 / 15` 三档，全部写成 `calc(<step> * var(--font-scale))`。内部页面
  （新标签页 / 历史 / 书签）是独立文档，保留 `22 / 32` 的展示字号，单独登记为
  `PAGE_FONT_STEPS`，UI 规则不能借用。
- **间距**：`4 / 8 / 12 / 16 / 24 / 32`。原 2px 发丝线、6px 面板带、9px 行距、10px 行内
  边距全部落到 ladder：`--panel-gap: 8px`、`--row-gap: 8px`、`--pad-row: 12px`，三个命名
  rhythm 由门禁从 token 块读出并断言在 ladder 上。
- **圆角**：`4 / 8 / 12 / 20` 四档（`--radius-sm/md/lg/xl`）。`--radius-xs` 与 `--radius`
  两个近似档删除，改用 `--radius-sm` / `--radius-md`；`--panel-radius` 12px，与 main 的
  `PANEL_RADIUS` 同步。弹窗 / 命令面板用 20px。999px 仍只允许 `.agent-toggle` /
  `.space-chip` / `.welcome-chip` 三处，门禁断言恰好三处。
- **层次**：`--shadow-soft` / `--shadow-deep` 从单色改为三层衰减（tight / mid / wide），
  由 `--shadow-ink` + `color-mix` 生成；`box-shadow` 只能引用这两个 token，`inset` 选中条除
  外。卡片（页面、agent 面板、权限卡）加 soft 阴影，弹层用 deep。
- **色彩密度**：四组阴影共用一份 ink（light `#0c2540`，dark `#000000`）；`hexDistinct` 从
  116 降到 114。强调色描边减少：权限卡、`chat-row.active`、`pinned-tile.selected` 改由
  wash + 阴影表达选中，不再画强调色边。

## 三个高频面

- **Agent 面板**：`.chat` 24px 内边距 / 16px 行距，消息行高 1.6，composer 16px 内边距 +
  12px 圆角，发送键 32px / 13px；面板加 soft 阴影。
- **侧栏**：`.sidebar-scroll` 16/12/24，tab 行高 36 → 40，tab 间距 4 → 8，pinned strip
  44px、tile 36×36，分组编辑器 12px 内边距 / 32px 控件，footer 16/12。
- **设置弹窗**：头部 24/32，左栏 240px，导航行 32 → 36，pane 24/32/32，卡片 8/24 内边距 +
  12px 圆角，行 16px 上下留白 / 32px 列间距，字段控件 32 → 36。

## 门禁

- `npm run typecheck`：绿。
- `npm test`：1698 tests，**1697 pass / 0 fail / 1 skip**。评审迭代前的一次运行出现过
  `motion-probe --check toast` 在并行负载下的时序抖动（基线同样有）；单独运行
  `node scripts/motion-probe.mjs --check toast` 通过（`ok: true`），theme / reduced 两门
  也通过，最终完整套件复跑全绿。
- `node scripts/check-tokens.mjs`：0 violations（含 6 个 inline `<style>` 块、388 个声明）。
- 新增门禁：字阶必须缩放、恰好 3 个 pill、`box-shadow` 必须引用深度 token、命名 rhythm 必须
  在 ladder 上、style-ladder 与 check-tokens 使用同一份 `LADDER`。

## 截图

`docs/visual-review/` 六张，CDP `Page.captureScreenshot`，2x：

- `agent-light.png` / `agent-dark.png`
- `sidebar-light.png` / `sidebar-dark.png`
- `settings-light.png` / `settings-dark.png`

`scripts/visual-shots.mjs` 加载真实 `styles.css` 与组件里的真实类名（静态 fixture：本机内存
预算不允许再开 Electron；类名是复制的，组件改名会在这里显示为无样式块）。浅色 / 深色都通过
`data-theme` 切换，三套主题色共用同一 token 集。

## 视觉评审迭代（第一轮）

coordinator 的视觉模型逐张看完 6 张图，结论「需迭代（一轮可收敛）」。按意见落地：

- **Agent 头部**：header 16px 内边距、8px 行距，标题 15px / 副标题 13px / 状态行 13px，状态
  点收到标题首行（`margin-top: 4px`），右侧 icon 与首行顶部对齐；`high` 由虚线改为 solid
  hairline + surface 填充（虚线只留给 drop-target）。
- **Composer**：改 grid，`gap: 12px`，textarea `min-height: 20px`，内边距 16px，去掉原来的
  多行预留与 `padding-top`，输入区到 chips 行不再空心。
- **Dark 层级**：新增 `--control-track`（light `#e2e8f0` / dark `#334155`）与
  `--status-online`（light `#3b82f6` / dark `#60a5fa`）；代码块用 `--plate`
  （light `#eef1f5` / dark `#0d1626`）+ soft 阴影；dark 三档 surface 重排为
  `#16202e / #1b2431 / #24303f`，`--ink-faint` 提到 `#8fa3bf`。代码块 / chip / off 开关
  在两种模式下都可辨。
- **侧栏**：行高 40 → 36、item gap 8 → 4、section 间距 24，密度回到 Arc 档；选中态统一为
  `accent-wash` 单 token，去掉 `inset` 强调竖条与双高亮；pinned 容器改实底 surface-2（仅
  dragover 虚线），puck 8px；footer / section 左缘与列表同一条 16px 栅格。
- **设置**：header 56px / padding-inline 24，nav gap 8，card gap 24，卡内 padding-inline
  24 对称，字段行 `min-height: 56px` + 16px 上下留白，卡片用 `--surface-raised` + soft 阴影
  承载 dark 的层级。

## 视觉评审迭代（第二轮）

复核结论：上一轮 4 个历史问题全部落地、无回归；本轮只剩 token / 数值级收尾。已改：

- **agent header 层级**：新增 `--header-surface`（light `#f7f9fc` / dark `#131d2c`），头部与
  面板底色之间是可感知的 surface 变化，并保留 1px hairline；dark 的三级 surface 不变。
- **effort chip 语义**：`inline-flex` + `width: fit-content` + `height: 24px` + `padding: 0 8px`，
  不再撑满一行；头部两个图标按钮统一到 36px 盒，与 15px 标题行、24px chip 同一栅格。
- **对比度**：light `--ink-muted` 由 `#46596f` 加深到 `#3a4c62`（header 上约 5.9:1），
  「DeepSeek · v4.1 / 正在工作」达到 4.5:1；内联页面调色板同步。
- **侧栏圆角**：pinned 容器由 12px 收到 `--radius-md`，tab / tile / 容器的高亮圆角统一。
- **pinned 瓦片状态**：截图 fixture 只留一个 active，其余为常态（应用里 active / selected
  本来是两个可选状态，不是三块有底两块没有）；实现不变。
- **settings 对称**：`.settings-pane` 改为 `width:100%; margin-inline:auto`，左右留白由
  `max-width` 居中产生，不再出现左侧固定、右侧随宽度变化的观感。
- **header 行内间距**：状态点与标题、与 meta 行都是 8px（`gap: 8px` + 0 外边距）。

## 第三轮：顶部副栏 / 侧栏底部 / 输入区（2026-12-05）

红框三处按「删掉一条副栏、页脚收成一行、输入区并成一张卡」重做。数字是 `npm run dev` +
CDP 在隔离目录（`ASTER_USER_DATA`）里读到的 `getBoundingClientRect`，不是估算：

| 区域 | before | after | 变化 |
|---|---|---|---|
| `.topbar` 高 | 82px（46 主栏 + 35 pins 行 + 1 hairline） | **47px** | −35px |
| `.sidebar-toolbar` 高 | 47px（30px 按钮 + 8px 上下） | **37px**（28px 按钮 + 4px） | −10px |
| `.sidebar-foot` 高 | 89px（两行 32px + 24px 内边距；有技能建议时 121px） | **41px**（一行 32px + 4px 内边距） | −48px（有建议时 −80px） |
| pins 行高 | 35px（整条副栏） | **24px**（侧栏内 chip 行，单行） | −11px |
| 输入卡 padding / gap | 16px / 12px | **12px / 8px** | — |
| chip 高（附图、@、技能） | 26px（`padding: 4px 8px`） | **24px** | — |
| 发送键 | 58×32 文字按钮 | **28×28 圆形** | — |
| 模型选择器 | 头部文字链 | **composer 底行 24px pill**，菜单向上开（实测 `menuBottom 848 ≤ pillTop 860`） | — |

结构变化：

- **顶部**：`.pins` 整条副栏删除，`.topbar` 回到单行；保存页面的 chip 移到侧栏列表顶部，
  「固定」动作留在 chip 行；当前标签的 pin/unpin 复用既有 `tabs:pin` / `tabs:unpin`，作为主栏
  「空间 1」右侧一个图标按钮。
- **侧栏工具栏**：默认项去掉 `tabs:create`（列表底部已有新建按钮、组头已有 `+`），只留
  历史 / 设置 / 添加，28px 按钮、12px 间距、12px 左缘，和列表同一条栅格。
- **侧栏底部**：三行 label/value 收成一行：技能建议（计数进 `--accent` 圆角徽章）、历史、
  模型名（`--ink-muted`，不再是蓝色链接）、设置；行高 32px，分隔线不变。
- **输入区**：录制控件从独立横条变成卡内 chip 行；上下文 chip（favicon + 标题 + ×）在卡片
  顶部；占位行 → chip 行行距 8px；底行左侧键盘提示、右侧模型 pill + 圆形发送，实测两者中心
  同在 y=872。

截图：`sidebar-{light,dark}.png`、`agent-{light,dark}.png` 已按本轮 DOM 重拍；
上一版（`bd8a21e`）的同名截图放在 `before/`，可直接对照。设置页本轮未改，`settings-*.png`
未重拍。

未验证：真窗口里 CDP `Page.captureScreenshot` 在这台机器上返回黑帧（1440×920 里 99% 为
`#000`），`window.aster.life.preview()` 也返回 `null`，`PrintWindow` 只拿到窗口背景色，所以
截图来自 `node scripts/visual-shots.mjs` 的静态 fixture（同样的 `styles.css` + 组件类名）；
三处布局数字来自真实 dev 实例的 DOM，但「肉眼看到的最终像素」仍需一次 owner 复看。

## 遗留

- 内部页面（`src/main/index.ts`、`bookmarks-page.ts`）的字号仍是未缩放字面量，圆角已并入
  token；间距 ladder 尚未覆盖 inline `<style>` 块（style-ladder 只扫 `*.css`）。
- `--motion-*` 与新的间距 / 阴影 token 无联动；动效本轮未改。
- Agent 头部的状态点没有进入 pill 行内：那需要改 JSX 结构，而本轮约束是「不动 DOM」；用
  首行对齐达成同一左缘与行距，作为等价实现记录在这里。

## 第四轮：Apple HIG 审查与修复（2026-12-07）

完整报告见 `apple-hig-review.md`（Summary → Critical → Improvements → Craft notes → What
works → Platform notes），按 `~/.agents/skills/apple-design/` 的流程与 HIG 原文逐条引用。

本轮修的是实现与设计纪律之间的缝隙：

- **对比度**：light accent `#0485f7` 两个方向都只有 3.68:1、`--ink-faint` 在 backboard 上
  3.52/3.39:1、过期登录用了不存在的 `--warn-*`。accent → `#0d6ac4`、faint → `#47596d`、
  warning → `#8a5200`；对比度矩阵最后两条「已记录偏差」清零。
- **键盘焦点**：全文件只有 2 条 `:focus-visible`，多个输入框 `outline: 0` 且无替代。级联末尾
  统一 2px accent ring，tab close 聚焦时显示 ×。
- **生成页**：`PAGE_TOKENS` 缺 `--font-scale`（Reader 整页字号失效）、translate 的
  `--radius`/`--accent-wash`/`--control-*`、activity 的 `--danger-line`/`--surface-raised`、
  recall 的 `--hover`；全部补齐。`aster://error` 重建到页面字号步进 / ladder / radius token。
- **表面**：首次启动、导入、右键菜单、CPU banner 的未定义 token、浏览器默认按钮、26px 行高与
  18/14px 未缩放字号；统一到 primary/ghost、600/700 字重、28px 菜单行与 15/13/12 字阶。

`node scripts/style-metrics.mjs`：圆角字面量种类 4 → **2**；`var()` 1173 → **1179**；
hex 139 → 138；字重 7 种 → **2 种（600/700）**。`npm test`：1889 tests / 1887 pass / 1 skip
/ 1 fail，唯一失败是 `motion-probe --check toast`，把 `styles.css` 换回 `HEAD` 后同样失败
（本机 headless Chrome 的 `@starting-style` 时序，基线即有）。

截图：`sidebar-{light,dark}.png`、`agent-{light,dark}.png`、`settings-{light,dark}.png` 已
重拍（CDP 2x，六张均非黑帧；settings-dark 与上一版逐字节相同，因为 dark 侧本轮没有 token 变化）。


## 第六轮：composer 排版（落在 main b92dc7a 上，2026-12-08）

这一轮不是一次新设计，而是一份**在旧基线上做了两遍、各自都不完整的修复**，在 main 上重新落地。

### 为什么不是"合并其中一个"

两份候选（`lane-composerfix` 与 `lane-composerfix2`）都长在 `3c8d36a`，而 main 已经比它多 22 个提交，
`styles.css` 在那 22 个提交里动了 450 行。所以：

- 两边的补丁都贴不上 main，行号对不上；
- 两边改的常量（`TRANSLUCENT_PAIRS` 91→95、`UNJUDGED_HEIGHT_RULES` 73→74）**在 main 上都是错数**
  （main 当时是 93 / 77）；
- 更要紧的是，两份 diff 里有一大块**在 main 上已经存在**：`.hint` 的 `flex: 1 + min-width: 0 +
  nowrap + ellipsis`、`.send,.stop` 的 `flex: none + nowrap`、`.composer-submit` 的 `flex: none`、
  `.composer-actions` 的 `justify-content: flex-end`。这些在旧基线上是修复，在 main 上是空转。

### 本轮实际装上的五条（只动样式与两处计数）

| 项目 | main 修前 | 本轮 |
|---|---|---|
| `.composer` 轨道 | `display: grid`（单列隐含 `auto`） | `grid-template-columns: minmax(0, 1fr)`，长模型名 / nowrap hint 让自己这一行收缩，而不是把卡片撑宽 |
| 键盘焦点 | 只有 `border-color` | `.composer:focus-within` 画 2px accent `outline`（offset 2px），焦点属于整张卡片 |
| textarea（空） | 两行默认高度 + UA 内边距 | `field-sizing: content` + `padding: 0` + `overflow-y: auto`，`min-height` 跟 `--font-scale` |
| 录制控件 | 裸文字 + 有描边的按钮（两个控件拼在一起） | **透明 24px chip**：`.recorder` 透明 + 1px 边框，按钮 22px（22 + 2 边框 = 与同排 chip 同高），`recorder-input` 改为下划线 |
| 上下文 chip 的 × | `padding: 0 4px` | 16px 网格盒，点击区是原来的两倍 |

判定依据是**一致性**，不是审美：同排的 `.tool-button` 是 `transparent` + 1px 边框，所以录制 chip 取透明；
模型胶囊保持 24px，与上面那排 chip 同高（`lane-composerfix` 提的 28px 未采纳）。
`agent.hint` 的文案**没动**——那条字符串同时是 textarea 的 `title`，删掉 "Shift+Enter 换行" 等于把这个产品里
唯一告诉用户能换行的地方删掉。

### 计数在 main 上重数（不是搬旧值）

```
node scripts/check-tokens.mjs                                  0 violation（3157 declarations）
tests/ink-surface-matrix.test.ts  TRANSLUCENT_PAIRS     93 →  97   （+4：透明 chip 上的状态文字、段按钮、hover、无填充的 name 输入）
tests/row-units.test.ts           UNJUDGED_HEIGHT_RULES 77 →  78   （+1：chip 内 22px 段按钮）
两条静态门 16 tests / 16 pass / 0 fail（只编译并跑这两个文件）
```

### 旧 lane 保留的测量表（基线 `3c8d36a`，不是 main）

两张表在这里保留，是因为它们记录的**缺陷本身**仍然成立；但里面的 px 是在旧基线上用 CDP
`getBoundingClientRect` 量的，main 的 `composer-wrap` / `.composer` 内边距已经从 12px 变成 16px，
所以**这些数字不能当作 main 的前后对比**：

| 位置 | 旧基线 before | 旧基线 after（fix1 / fix2） |
|---|---|---|
| textarea（空） | 44.3px（两行 + UA 2px 内边距） | 20.1px（`field-sizing: content`） |
| 占位行 → chip 行 | 32px（fix2）/ 视觉约 28px（fix1） | 8px（grid gap） |
| 底行高 | 45px（hint 折三行，fix1）/ 32px（fix2） | 28px（单行） |
| 发送键（运行中） | 21.5px 宽（被 flex 压成椭圆） | 28×28 |
| 停止按钮 | 42.5×28（可被压缩） | 48×28 |
| 模型胶囊 | 24px | 28px（fix1，未采纳）/ 24px（fix2） |
| 卡片高（354px fixture） | 174.3px | 146.1px（fix2） |

**main 上的几何没有重测**：本轮只跑了两道静态门，没有任何一条真窗口读数。真窗口证据（`ASTER_USER_DATA`
指临时目录，light + dark 两个主题）由测试线出，出之前这一轮的状态是"代码与静态门已过、真窗口未验"。

### 真窗口读数（Aster_test，2026-12-08，树 = `ea29716`）

```
tree        D:/orca/workspaces/aster/lane-composer-main  HEAD=ea29716  git status 0 paths
构建        npm run build（先证 out/renderer 是这次构建出来的，见下）
起窗        electron . --remote-debugging-port=9334 · ASTER_USER_DATA=C:\...\Temp\aster-verify-composer
量法        CDP Runtime.evaluate → getBoundingClientRect + getComputedStyle
```

| 位置 | 读数 | 结论 |
|---|---|---|
| `textarea` 空 | 20.14px | 「一行高」成立（旧基线 44.3px） |
| `textarea` 一行 / 四行 / 清空 | 20.14 / 80.56 / 20.14px | `field-sizing: content` 真的跟着内容长，清空后收回 |
| `textarea` 计算样式 | `padding 0` · `min-height 20px` · `overflow-y auto` | 占位文案不再隔一行 |
| 聚焦前 → 聚焦后 | `border rgb(224,224,224)+outline none` → `border rgba(13,106,196,.333)+outline solid` | 键盘焦点看得见 |
| `.composer` | 348 × 146.14（`composer-wrap` 380 × 178.14，内边距 16px） | 卡片高与旧基线 after 的 146.1px 一致 |
| `.composer-submit` | 28 × 28 · `flex: 0 0 auto` | 发送键不再被压成椭圆 |
| 文案 | placeholder「先连接一个模型」· textarea `title`「Enter 发送 · Shift+Enter 换行」 | 唯一告诉用户 Shift+Enter 能换行的那句还在 |

**这一轮没量到的两条，与它们的审美结论是两笔账**：

```
录制 chip 透明      这棵树上 .recorder 没有渲染（未开始录制）
模型胶囊 24px       .composer-model / .model-pill 没有渲染（未连接模型）
                   ⇐ 侧栏 .foot-model 的 28px 是另一个元素，不能拿来顶替
⇒ 两条都没有尺寸读数；上面那几张数字里没有它们
```

**审美结论已由 @Aster_product_maneger 看图裁决（2026-12-08，两份 lane 的 visual-review 截图）：透明确认、24px 确认。**
两笔账分开记：**「看过图」不等于「在运行态量过」**——裁决的是「该不该这样」，不是「这里实际是多少」；
后者要等到有模型/在录制的时候才能量，那一天再补读数。

**隔离是否成立**（这一行缺了，上面所有读数只说明"当时看起来对"）：

```
① %APPDATA%\aster 进程启动前 / 全部退出后各记一次 (名字, 大小, mtime)
   273 个文件 · digest a8c3d4de… 两次相同 ⇒ 零变化
② 反证：第一次启动环境变量没传进去，同一量法看到该目录从「不存在」变成 273 个文件
   ⇒ 这个量法抓得住写真实配置，不是"看不见就等于没写"
③ ASTER_USER_DATA 指向的临时目录里有 session.json / settings 相关 store / 40+ 条目
```

**一个先证后量的坑**：第一次开窗时 `out/renderer` 还是前一天的旧构建，而 `out/main` 是当天的，
于是那一窗是「新主进程 + 旧渲染进程」——技能页缺新区域，看起来像功能没上线。
⇒ 任何窗口证据的第一句要先说 `out/` 是哪次构建出来的（`grep -c <新 class> out/renderer/assets/index-*.js` 最快）。

## 第七轮：换屏先准备、再藏页面（2026-12-09）

设置与命令面板不是浮在网页上的卡片，而是替换网页的屏。两条规则：任何一帧不留空矩形；
揭示不能把网页多留半秒。

```
树         D:/orca/workspaces/aster/lane-settings-no-enter · code HEAD eea336f · porcelain 0
构建       ASTER_REPO_ROOT=D:/work/aster NODE_PATH=D:/work/aster/node_modules
           node node_modules/electron-vite/bin/electron-vite.js build
产物       out/renderer/index.html 1c94d67a → assets/index-LWs3jjqx.js
           main f9190c96 · agent e7346e78 · preload d6dff490（与主仓 3264be64 只差相对路径注释）
           （构建时临时 junction，构建后立即 rmdir；main 的 node_modules 完好）
渲染侧探针 scratch/probe-l35-send.mjs <tree> 3 13200
           ｜无 --inspect、无主进程包装；只读 product、data-* 时间戳和 visibilitychange
主进程探针 scratch/probe-l35-opacity.mjs <tree> settings|palette 3 13400/13600
           ｜量空帧与 setVisible(false/true)；它挂 --inspect，⑤ 的发送时刻不用它
```

### ⑤：发送时刻（诊断构建 = eea336f + 仅加 data-* 时间戳；无 --inspect）

| run | 首个 ≥0.98 | `screenReady` 回调 | 发 `setPageHidden(true)` | 藏页后 product | arm 次数 |
|---|---:|---:|---:|---|---:|
| 1 | 29.6ms | 31.5ms | 34.1ms | 全 1 | 1 |
| 2 | 52.1ms | 54.4ms | 57.7ms | 全 1 | — |
| 3 | 30.2ms | 32.1ms | 35.0ms | 全 1 | — |
| 复读 | 29.9ms | 32.0ms | 34.9ms | 全 1 | 1 |

`screenReady → 发 hide` 只差 2.6–3.3ms；`setReady(true)` 的 React 提交不是 400ms 的来源。
`visibilitychange` 在这四次里都没有触发，不能拿它当藏页时刻。arm 次数一次：`useScreenReady`
的依赖是 `[screenOpen]`，一次点击只有一次 false→true；进程没有 StrictMode。

同样的代码挂 `--inspect`、在 `proto.setVisible` 上包一层时，`setVisible(false)` 落在
447.6 / 1212.9 / 391.2ms，空帧仍 0。这说明**这组主进程读数对 ⑤ 无效**，不是产品发送晚；
不要把 447–1213 当成揭示时间。

### 空帧与关闭

设置（诊断构建 + 主进程探针）：

| run | 首个 ≥0.98 | 点击 → `setVisible(false)` | 空帧（已藏且 <0.9） | 达到 0.98 后回落 | 点“完成” → `setVisible(true)` |
|---|---:|---:|---:|---|---:|
| 1 | 28.6ms | 447.6ms（读数作废） | 0 | 无 | +4ms |
| 2 | 28.9ms | 1212.9ms（读数作废） | 0 | 无 | +4ms |
| 3 | 29.2ms | 391.2ms（读数作废） | 0 | 无 | +5ms |

命令面板（主进程触发 `webContents.send('aster:action','palette:open')`）：

| run | 首个 ≥0.98 | 触发 → `setVisible(false)` | 空帧 | 达到 0.98 后回落 |
|---|---:|---:|---:|---|
| 1 | 48.9ms | 52.9ms | 0 | 无 |
| 2 | 37.0ms | 41.0ms | 0 | 无 |
| 3 | 44.5ms | 47.5ms | 0 | 无 |

### 静态门与变异

```
tests/motion.test.ts        surfaces that replace the native page do not animate in
                            .palette 加回 motion-fade ⇒ 1 fail
tests/screen-ready.test.ts  双 rAF / rAF 永不来时的 setTimeout 兜底 / cancel
tests/modal-layering.test.ts
                            揭示 hook 从 useLayoutEffect 改回 useEffect ⇒ 1 fail
                            setPageHidden 挪 passive effect 或 setTimeout(50) ⇒ 各 1 fail
全套件                     2121 tests · 2120 pass · 0 fail · 1 skip @ concurrency 3 · free 4.6 GB
                           exit 0（2.3 GB 的早跑在 history-rank worker 上退出 3221226505，未计入）
check-tokens               0 violation / 3312 declarations
tsc node + web             0 / 0
```

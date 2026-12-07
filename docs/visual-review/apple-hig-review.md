# Apple HIG 视觉审查：Aster 浏览器（2026-12-07）

审查对象：Electron + React 19 桌面浏览器，Windows 10。表面覆盖侧栏、Topbar、Agent 面板、
设置、首次启动、导入、右键菜单、生成页（错误 / 翻译 / Reader / Activity）、Quick Look、撤销
toast。截图来自 `scripts/visual-shots.mjs` 的 CDP 2x 渲染（真实 `styles.css` + 组件类名），
对比度由 token 值直接计算，不靠目测。

## Summary

**评级：Good（修复后）。** 设计论点清楚：窗口是一块单一色族的 backboard，内容与面板是浮在上面的
“面”，而不是靠描边和渐变堆出来的层次。它会被记住的是 **backboard + 浮起的白色卡片 + 同心圆角**
这一套构图，以及“强调色只给动作”的克制。

本轮修掉的是设计纪律与实现之间的缝隙，不是风格：浅色强调色和三级墨色在蓝色 backboard 上低于
AA；生成页引用了共享 token 块里不存在的变量（Reader 的整页字号因此失效）；键盘焦点在多个输入
框上完全不可见；首次启动和导入面板用的是浏览器默认按钮。修复后 Critical 清零；剩余问题集中在
内部生成页的字号/间距尚未统一，属于 Medium。

## Critical（全部已修复）

### C1. 浅色强调色两个方向都只有 3.68:1

- **What**：light `--accent` `#0485f7`。白字压在填充上 **3.68:1**，强调色当文字压在白面上
  **3.68:1**，压在 `--accent-wash` 上 **3.28:1**。受影响的是 send、`--primary`、侧栏角标、
  `.signins-state`、`.toast-action`、`.markdown a` 等 12–13px 文字。
- **Why**：`accessibility.md › Vision`：文本 ≤17pt 需 **4.5:1**；“Use standard contrast
  calculators… WCAG Level AA as guidance”。`color.md › Best practices`：“Make sure all your
  app's colors work well in light, dark, and increased contrast contexts.”
- **Fix**：light `--accent` → `#0d6ac4`，`--accent-wash` / `--accent-line` 同步。白字 **5.42:1**，
  白面文字 **5.42:1**，wash 上 **4.70:1**。dark 与 lavender/mint 已达标，未动。
- **Commit**：`bba7a5f`

### C2. 三级墨色在 backboard 上 3.52 / 3.39:1

- **What**：light `--ink-faint` `#5c6e83` 对 `--backboard-side` **3.52:1**、对
  `--backboard-foot` **3.39:1**。侧栏 group label、tab presence / private / muted、空 pinned
  提示都在这两种底色上。
- **Why**：同 `accessibility.md › Vision` 的 4.5:1 门槛；`dark-mode.md › Dark Mode colors`
  也要求“minimum… no lower than 4.5:1”。
- **Fix**：light `--ink-faint` → `#47596d`：backboard-side **4.84:1**、backboard-foot
  **4.67:1**、surface-secondary **6.48:1**、plate **5.89:1**。仍明显浅于 `--ink-muted`
  （backboard 上 5.91:1），三级层次保留。
- **Commit**：`bba7a5f`

### C3. 过期登录状态用了不存在的 `--warn-*`，静默退回强调色

- **What**：`.signins-expiring .signins-state` 写的是
  `var(--warn-wash, var(--accent-wash))` / `var(--warn-text, var(--accent))`。两个 token 都不
  存在，于是“即将过期”与普通状态同色，且继承 C1 的 3.28:1。
- **Why**：`color.md › Best practices`：“Avoid using the same color to mean different things.”
  状态词本身已经说明发生了什么，颜色只应把它和普通状态区分开。
- **Fix**：改用 `--warning-wash` + `--warning`；light `--warning` 由 `#b26a00`（白面
  **4.24:1**）加深到 `#8a5200`（**6.39:1**），星标图标同步变深。
- **Commit**：`bba7a5f`

### C4. 键盘焦点在多个控件上不可见

- **What**：全文件只有 2 条 `:focus-visible`。`.address input`、`.composer textarea`、
  `.skills-input`、`.adblock-input`、`.find-bar-input`、`.recorder-input` 写了
  `outline: 0/none`，且没有 focus 态；`.tab-close` 在未 hover/active 时 `color: transparent`。
- **Why**：`accessibility.md › Speech`：“Let people use the keyboard alone to navigate and
  interact with your app.” `focus-and-selection.md › Best practices`：“Indicate focus using
  visual appearances that are consistent with the platform.”
- **Fix**：在级联末尾为 button/input/textarea/select/summary/a/[tabindex] 统一
  `outline: 2px solid var(--accent); outline-offset: 2px`（等特异性、后写者胜，覆盖既有
  `outline: 0`）；`.tab-close:focus-visible` 同时把 × 显示出来。
- **Commit**：`7517333`

### C5. Reader 页的 `--font-scale` 未定义，整页字号失效

- **What**：`reader.ts` 的每个 `font-size` 都是 `calc(<step> * var(--font-scale))`，但
  `PAGE_TOKENS` 没有声明 `--font-scale`。自定义属性无效会使整条声明在计算值阶段失效，Reader
  的 32/15px 排版退回浏览器默认。
- **Why**：`typography.md › Ensuring legibility`：正文与标题必须落在可读的规格上；
  `layout.md › Adaptability`：文本尺寸变化时布局必须仍然成立。
- **Fix**：`PAGE_TOKENS` 增加 local `--font-scale: 1`（生成页是独立文档，渲染器的缩放值无法
  跨文档到达；1 恢复设计值）。同一提交补齐 translate / activity / recall 引用的缺失角色。
- **Commit**：`93d70cc`

### C6. 生成页引用了共享块里不存在的角色

- **What**：translate 的 retry 链接用 `--radius`（已删除的 token）、note 用 `--accent-wash`、
  按钮用 `--control-rest` / `--control-hover` / `--border-strong`；activity 用
  `--danger-line` / `--surface-raised`；recall 用 `--hover`。缺失时整条声明无效：按钮没有
  圆角与底色，notice 没有边框。
- **Why**：`color.md › System colors`：“Avoid hard-coding system color values”；反过来，引用
  一个不存在的角色同样会让语义丢失。`layout.md › Visual hierarchy`：容器形状应表达分组。
- **Fix**：把上述角色补进 `PAGE_TOKENS` 的 light/dark 两块，值与渲染器一致；translate 的
  `--radius` 改为 `--radius-md`。
- **Commit**：`93d70cc`

### C7. `aster://error` 不在页面的字号 / 间距 / 圆角体系里

- **What**：h1 28px、正文 14px、target/按钮 8px 圆角（字面量）、顶部 88px padding、按钮间距
  10px、code 6px margin；字体权重 650。整页没有 `--font-scale`。
- **Why**：`typography.md › Ensuring legibility` 与 `layout.md › Visual hierarchy`；错误页是
  用户最需要读懂的一页，不能是体系外的一页。
- **Fix**：h1 22px、正文 14px、辅助 13/12px，全部 `calc(… * var(--font-scale))`；间距落回
  8/12/16/24/32；圆角用 `--radius-md`；链接与 details 增加 `:hover` / `:focus-visible`。
- **Commit**：`93d70cc`

### C8. 首次启动与导入面板使用了浏览器默认控件

- **What**：`first-run.tsx` / `import-panel.tsx` 里的 `<button>` 没有类名，Electron 在深色
  模式下仍会给它们 UA 外观；`import-settings.tsx` 与 `import-panel.tsx` 还引用了
  `--text-dim`、`--line` 两个不存在的 token，导致说明文字无颜色、结果区分隔线消失。
- **Why**：`buttons.md › Style`：“In general, use a button that has a prominent visual style for
  the most likely action in a view.” 以及“Use style — not size — to visually distinguish the
  preferred choice among multiple options.” 首次启动的“开始导入”和导入的“运行”应各是唯一
  prominent 动作，跳过 / 预览是次级。
- **Fix**：复用现有 `.primary` / `.ghost`；`--text-dim` → `--ink-muted`、`--line` →
  `--separator`；标题 18px → 15px，正文 13/12px 走 `--font-scale`，间距回到 ladder。
- **Commit**：`723548c`

## Improvements

### H1. 字重有七个值，但只有两个角色（已修复，High）

- **What**：`620 / 650 / 700 / 720 / 750 / 800` 混用，同一层级在不同组件里差 10–30 个权重单位。
- **Why**：`typography.md › Conveying hierarchy`：“Adjust font weight, size, and color as
  needed… Minimize the number of typefaces you use.”
- **Fix**：收敛到 **600 / 700**（正文 400）。生成页标题的 650 一并改为 700。
- **Commit**：`4d9eedd`

### H2. 右键菜单的行高与内边距在 ladder 之外（已修复，High）

- **What**：行高 26px、菜单 padding 6px、行内边距 `0 10px`、分隔线 `4px 6px`，与
  `.toolbar-menu` / `.engine-menu` 的 8px 节奏不一致。
- **Why**：`accessibility.md › Mobility`：macOS 控件默认 **28×28**，最小 20×20；菜单行的
  舒适命中区不应比同类菜单更小。
- **Fix**：行高 28、菜单 padding 8、行内边距 `0 8px`、分隔线 `4px 0`；`place()` 的高度估算
  同步为 `rows * 28 + 16`。
- **Commit**：`723548c`

### H3. 新建标签行比列表多缩进 8px（已修复，Medium）

- **What**：`.new-tab` 的 `margin: 0 8px` 叠在 `.sidebar-scroll` 的 16px 内边距上，左缘 24px；
  tab 行与 pinned strip 的左缘是 16px，tab 图标在 28px。
- **Why**：`layout.md › Visual hierarchy`：“Align elements to make them easier to scan.”
- **Fix**：`margin: 0; width: 100%`。实测 `.tab` 左缘 16、`.new-tab` 左缘 16、tab 图标 28。
- **Commit**：`4d9eedd`

### H4. 媒体面板用字面量圆角且没有入场动效（已修复，Medium）

- **What**：`.media-panel` 12px、`.media-item` / `.media-choice` 8px；同一层的其他菜单都有
  `motion-drop`，它没有。
- **Why**：`motion.md › Best practices`：“Add motion purposefully… brief and precise”；
  同类浮层应共享同一套出现语言。
- **Fix**：改用 `--radius-lg` / `--radius-md`；加入 `motion-drop` 组。字面量圆角种类由
  4 → 2（只剩 50% 与 999px 两个形状）。
- **Commit**：`4d9eedd`

### M1. 字距的 eyebrow 体系有五套（未改，Medium）

`group-label` `.18em`、dialog field `.1em`、permission-kind `.08em`、media/engine `.04em`、
newtab `.02em`。它们都在做同一件事（小号大写标签），建议统一到 `.08em`；`.18em` 在侧栏里比
它标注的行更响。

### M2. 没有 `prefers-contrast` / `prefers-reduced-transparency` 的答案（未改，Medium）

`prefers-reduced-motion` 有完整 1ms 下限与两个例外；另外两个系统辅助设置没有响应。
`--scrim-top` 是半透明顶栏，`prefers-reduced-transparency: reduce` 时应改为不透明
`--surface`；`prefers-contrast: more` 时可把 muted/faint 提升一档、加粗分隔线。

### M3. 历史 / 书签 / Activity / 未知内部页仍是未缩放字号与 ladder 外间距（未改，Medium）

这些页面是独立文档，当前门禁只检查颜色 / 半径 / 页面字号白名单，不检查间距与是否缩放。
`index.ts` 中仍有 14/20/22/30/88 等间距与未缩放的 12/13px。建议下一步把
`style-ladder` 扩展到 `src/main` 的 CSS 模板，并统一用 `calc(* var(--font-scale))`。

### M4. `.tab-close` 22×22 低于桌面默认 28×28（未改，Low）

高于 HIG 的 20×20 最小值，行高 36 也给了周围空间；如果要更稳，可把盒子扩到 24 或 28 而保持
11px 图标。

### M5. `.brand-mark` 31×31（未改，Low）

图标尺寸可以是任意值，但 31 不在任何尺子上；32 与 topbar 的 46px 行、8px 圆角更自然。

## Craft notes

- **有观点。** 不是模板：`gradients 0`、`backdrop-filter 0`、没有奶油底 + 衬线 + 陶土色，也没有
  近黑 + 荧光绿。视觉世界来自产品自身：一个蓝色窗口底（backboard 的四个角色），内容面靠两级
  阴影和“面”而不是描边立起来；面板圆角与原生 `WebContentsView` 的圆角同值（`PANEL_RADIUS`
  与 `--panel-radius`），这是 Electron 里少见的“接缝也设计过”。
- **字体是载体，不是装饰。** 系统栈 + 3 档字号 + 2 档字重，层级由重量和留白承担；这在一个
  多语言（中文/英文）浏览器里是正确选择，汉字在小字号下比展示字体更稳。
- **可以再删一件配饰。** 侧栏的 group label 大写 + `.18em` 字距是全页最响的元素，而它标的是
  最不重要的分组名。收到 `.08em` 或改用 sentence case，侧栏会安静下来（判断，不是 HIG 条款）。
- **深色不是反色。** dark 只重写值，三档 surface 用 `#16202e / #1b2431 / #24303f` 承载层级，
  阴影 ink 变黑并加重；强调色 `#4ba3ff` 在深面上 6.24:1，白字在 accent 上 7.11:1。三套主题色
  都各写了 light/dark 两块，没有“半套主题”。

## What works

- **一个 token 一个含义**：1179 处 `var()`、78 个命名角色，0 个规则内颜色字面量；light/dark/
  lavender/mint 全部靠值块切换。
- **对比度矩阵是门禁，不是口号**：本轮把矩阵里最后两条“已记录偏差”清零（白字压 accent、
  faint 压 backboard），现在 21 个 ink×surface 单元全部独立通过。
- **状态不只靠颜色**：tab presence 有“工作中 / 等待输入”文字，owner badge 有“Agent / 我的”
  文字，签入状态有词；颜色只是强调。
- **动效克制**：只有入场，全部 opacity/transform；`prefers-reduced-motion` 用 1ms 下限而不是 0
  （保证 transitionend 仍触发）；主题切换期间显式禁用过渡，避免整窗交叉淡入。
- **桌面尺度**：composer 发送键 28×28、设置行 56px、列表行 36–40px、菜单 28px，均在 HIG
  桌面默认值附近；面板间距 8、圆角 12 与窗口形成同心关系。
- **空状态与错误状态是句子**：`empty-chat` 给下一步动作，错误页给地址、原因、重试与出口，
  证书错误不给“仍然继续”。

## Platform notes（Electron / Windows）

- 术语映射：sidebars → `NavigationSplitView` 的主列；toolbars → 窗口顶栏；settings → 独立设置
  窗口；sheets/popovers → dialog 与锚定浮层。Aster 没有 macOS 菜单栏，因此不按
  `the-menu-bar.md` 的“每个命令都进菜单栏”判罚；Windows 上以现有菜单/快捷键为准。
- 桌面命中区按 `accessibility.md › Mobility` 的 macOS 列：默认 28×28、最小 20×20。22px 的
  tab close 在最小之上、默认之下（M4）。
- 字体栈是 Segoe UI / Microsoft YaHei UI，宿主正确；SF Pro 不适用，不按 `typography.md` 的
  SF 规格判罚。
- 产品提供主题（跟随系统/浅/深）与 `dark-mode.md` “Avoid offering an app-specific appearance
  setting”有张力；默认“跟随系统”且浏览器主题是产品能力，记为取舍，不作为缺陷。

## 修复后指标

| 指标（`scripts/style-metrics.mjs`） | before | after |
|---|---|---|
| 圆角字面量种类 | 4（12px / 8px / 50% / 999px） | **2**（50% / 999px） |
| 字阶种类 | 3（12/13/15 × `--font-scale`） | 3（不变） |
| 间距种类（padding/margin/gap 并集） | 5 | 5（不变） |
| `var()` 使用 | 1173（78 个名字） | **1179**（78 个名字） |
| hex 字面量 | 139（120 distinct） | **138**（120 distinct） |
| box-shadow 声明 | 16（全部 token） | 16（不变） |
| 字重取值 | 7（620/650/700/720/750/800 + 600） | **2**（600/700） |
| 对比度矩阵已记录偏差 | 2 | **0** |

对比度（计算值）：

| 配对 | before | after |
|---|---|---|
| 白字 / accent | 3.68:1 | **5.42:1** |
| accent 文字 / 白面 | 3.68:1 | **5.42:1** |
| accent 文字 / accent-wash | 3.28:1 | **4.70:1** |
| `--ink-faint` / backboard-side | 3.52:1 | **4.84:1** |
| `--ink-faint` / backboard-foot | 3.39:1 | **4.67:1** |
| `--warning` / 白面 | 4.24:1 | **6.39:1** |

## 验证

- `npm run typecheck`：node + web 两个 project 均绿。
- `npm test`：**1889 tests / 1887 pass / 1 skip / 1 fail**。唯一失败是
  `motion-gates` 的 `motion-probe --check toast`（`interruption.removed=false`）。把
  `styles.css` 换回 `HEAD` 后同一条仍以完全相同的输出失败，确认是这台机器上 headless Chrome
  的 `@starting-style` 时序问题，不是本轮改动；`--check theme` 与 `--check reduced` 均
  `ok:true`。
- `node scripts/check-tokens.mjs`：`0 violation(s) across 3068 declarations`（另扫 6 个
  inline `<style>`、405 条声明）。
- `node scripts/style-audit.mjs`：type 196 scaled / 0 raw；spacing 0 离群；radius 0 离群；
  shadow 0 off-token。
- CDP 实测（Chrome headless，真实 `styles.css`）：
  - light `.send` / `.primary` 背景 `rgb(13,106,196)`、前景白；dark accent `#4ba3ff`。
  - `.tab-presence.running` `rgb(58,76,98)` / 600；dark `rgb(179,193,209)`。
  - `.signins-expiring` 前景 `rgb(138,82,0)`、背景 10% warning wash。
  - `.media-panel` 圆角 12px、`animation-name: motion-drop`。
  - `.tab` 左缘 16、`.new-tab` 左缘 16、tab 图标 28。
- 6 张 after 截图（CDP 2x，均非黑帧；浅色图内含新 accent 像素）：
  - `sidebar-light.png` / `sidebar-dark.png`
  - `agent-light.png` / `agent-dark.png`
  - `settings-light.png` / `settings-dark.png`

## 提交

| Commit | 内容 |
|---|---|
| `bba7a5f` | 强调色 / 三级墨色 / warning 对比度；状态色回退修复；矩阵偏差清零 |
| `7517333` | 统一键盘焦点环；tab close 聚焦可见 |
| `4d9eedd` | 二字重体系；媒体面板圆角 token + 入场动效；侧栏新建行对齐 |
| `723548c` | 首次启动 / 导入 / 右键菜单 / CPU banner 的 token、按钮与 ladder |
| `93d70cc` | 生成页 token 补全（Reader 缩放、translate/activity/recall 角色）；错误页重建 |

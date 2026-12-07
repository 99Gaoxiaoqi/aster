# Motion audit — every state change, by what it has to explain

Method: not a component list. Every place where something on screen changes state — appears,
disappears, moves, resizes, swaps content or icon, changes a number, is pressed, hovered, loads,
completes or fails — was read in the source and asked one question: **does the person understand
what just happened?** The token contract that came out of this is `docs/motion.md`.

Legend for 现状: **进** = entrance, **出** = exit, **↑180** = `--motion-base`, and so on.
Speed tiers are the five in `docs/motion.md`. "瞬时" means instant on purpose, with the reason
given. Unless noted, all applied motion animates only `transform`, `opacity` (plus colour/border on
small surfaces) and is interruptible by construction.

## 1. 出现 / 消失

| 表面 | 状态变化 | 现状 | 应该是什么（进/出/方向/时长） | 可打断 | 性能风险 |
| --- | --- | --- | --- | --- | --- |
| 侧栏标签行 | 新标签出现 | 首帧后行从左缘 4px 滑入（transform 150）+ 淡入（180），`@starting-style` 只对插入元素生效；首帧不播 | 进：4px + fade；从列表边缘来 | 是（CSS） | 仅 transform/opacity；50 行实测 0 long task |
| 侧栏标签行 | 标签关闭 | 瞬时消失，撤销 toast 说明去向 | 出：瞬时；高频关闭不拖尾 | — | 删除行不做退出，避免列表抖动 |
| 固定 tile | pin 出现/移除 | 同上（slide ↑180 / 瞬时） | 进 slide；出瞬时 | 是 | 同上 |
| 分组创建 | 编辑器出现 | rise ↑120 | 进 4px + fade，↑120 | 是 | 单块 |
| 分组展开/折叠 | 子行出现/消失 | 展开时子行 slide ↑180；折叠瞬时；chevron 仍为字符切换 | 行 slide；chevron 应旋转 ↑120 | 是 | 未做高度动画（layout） |
| 书签页行 | 页面出现 | 整页加载瞬时；hover 背景 ↑150 | 页面级不做入场（一次出现太多行） | — | 0 行入场成本 |
| 下载页行 | 页面出现 / 完成 | 加载/重载瞬时；hover ↑150；状态文字变色瞬时 | 同上；状态颜色可 ↑150 | — | 无 |
| 定时任务行 | 添加/切换/删除 | 行 rise ↑180；switch knob ↑150；删除 toast + undo | 进 rise；switch 跟手 | 是 | 列表短 |
| 市场卡片 | 拉取完成出现 | 行 rise ↑180 | 进 rise ↑180 | 是 | 列表短 |
| 建议 offer（回复内） | 出现 | rise ↑180 | 进 rise ↑180 | 是 | 单块 |
| 建议 offer（地址栏） | 出现 | drop ↓120 | 进 4px + fade，↓120（从锚点来） | 是 | 单块 |
| 撤销 toast | 出现 / 消失 / 替换 | 进：transition opacity/transform + `@starting-style` ↑180；出：`.leaving` 从当前值加速 120 离开，`transitionend`（opacity）移除，4s 兜底；新 id 隔离旧出 | 进 6px + fade；出 4px + 加速离开；中途打断不跳回 | 是（transition 从当前计算值重定向） | 单块 |
| 书签 mini-bar（星标保存确认） | 出现 | drop ↓120；2.5s 后瞬时消失 | 进 drop ↓120；出可加 fade | 是 | 单块 |
| Quick Look | 打开 / 关闭 | 原生卡片 bounds：260ms 进 / 180ms 出，ease-out；页面 scrim 260/180 淡入淡出；reduced → 0；打开中关闭从当前 bounds 反向（新动画先停旧计时器） | 从链接矩形长出/缩回；scrim 同步 | 是（每步读当前 bounds，旧步骤按 generation 作废） | 原生 bounds + 一次 CSS opacity |
| 设置弹窗 | 打开 / 关闭 | scrim fade ↑180 + dialog pop ↑180；关闭瞬时；dialog 加 `motion-live`，权限/扩展/profile/市场行首帧不播、之后插入的行才进 | 层进；关瞬时（返回页面已是反馈）；列表不以"全部刚到达"开场 | 是 | 单层 |
| 命令 palette | 打开 / 关闭 | scrim fade ↑180 + panel 平移/缩放 260；关闭瞬时 | 从顶部进入，↑260 | 是 | 单层 |
| 错误页 | 出现 | 页面加载瞬时 | 瞬时（整页，不是状态切换） | — | 无 |
| agent 回复块 | 新回复出现 | 仅增量消息 rise ↑180（`message-arrival.ts`：首载/切换会话视为历史，不播）；流式文本更新不动 | 进 rise ↑180；历史不重复入场 | 是 | 不会为整段历史建层；40 块实测 0 long task |
| 工具卡 | 出现 / 完成 / 展开 | 卡 fade ↑120；body 展开 fade ↑120；状态色 ↑150；运行中 dot pulse 1.6s | 进 fade；完成以颜色和文字说 | 是 | 单块 |
| 权限卡 | 出现 | rise ↑180 | 进 rise ↑180，从 transcript 下缘 | 是 | 单块 |
| find bar / hang bar / 队列 | 出现 | fade ↑120 | 进 fade；不占动画高度 | 是 | 单块 |
| 首启导入弹窗 | 出现 / 步骤切换 | 瞬时（内联样式，无 class） | 应 fade ↑180；步骤内容应 fade ↑120 | — | **未覆盖** |
| 扩展安装弹窗 | 出现 | overlay/dialog 规则覆盖（↑180） | 同设置弹窗 | 是 | 单层 |
| 空间 / profile 菜单 | 打开 | drop ↓120 | 从锚点 ↓120 | 是 | 单块 |
| 引擎菜单 / 工具栏菜单 | 打开 | drop ↓120 | ↓120 | 是 | 单块 |
| 右键菜单 | 打开 | drop ↓120 | 从指针处 pop/drop ↑120 | 是 | 单块 |
| 地址建议 | 打开 | drop ↓120 | ↓120 | 是 | 单块 |
| 禁用原因提示 | 2s 后出现 | drop ↓120 | ↓120 | 是 | 单块 |

## 2. 移动 / 变大小

| 表面 | 状态变化 | 现状 | 应该是什么 | 可打断 | 性能风险 |
| --- | --- | --- | --- | --- | --- |
| 标签 / tile 拖拽排序 | 拖动、跨组、插入 | 跟手（HTML5 DnD）；源行 0.45 透明、目标 outline 均为瞬时 | 跟手为唯一正确；不做 reorder 补间 | 是（指针驱动） | 无 |
| 分组折叠 / 展开 | 高度变化 | 列表高度瞬时；展开时行 slide | 高度不做动画（layout）；chevron 旋转 ↑120 | — | 避免整列 reflow |
| 侧栏显隐 | — | 侧栏常驻，无隐藏状态 | — | — | — |
| agent 面板开 / 关 | 宽度变化 + 出现 | 面板 slide 8px + fade ↑260（slow，与 motion.ts 分层一致）；宽度瞬时；关闭瞬时 | 面板本体进；页面宽度交给布局 | 是 | 面板单块 |
| 分屏 | 布局变化 | 原生 view bounds 瞬时，跟手 | 瞬时，跟手 | 是 | 无 |
| 窗口 resize | 布局变化 | 瞬时，跟手 | 瞬时 | 是 | 无 |
| Quick Look 打开时背景 | 背景缩放 | **未做 0.97 缩放**；以 scrim 0.28 淡化代替 | 采用 0.97 需要第二个原生缩放的 view；当前架构代价高 | — | **已知未覆盖** |

## 3. 换内容 / 数值

| 表面 | 状态变化 | 现状 | 应该是什么 | 可打断 | 性能风险 |
| --- | --- | --- | --- | --- | --- |
| 标签标题 | 导航完成换字 | 瞬时 | 瞬时：文字补间是噪音 | — | 无 |
| 下载进度 / 大小 | 数值更新 | 页面重载时更新，瞬时；无进度条 | 数值瞬时；进度条属功能，不属动效 | — | 无 |
| tab favicon | 图标更新 | `key={favicon}` 重挂 + fade ↑120 | 交叉淡入，不移动布局 | 是 | 单图 |
| pinned favicon | 同上 | 同上 | 同上 | 是 | 单图 |
| 语言切换 | 全界面文字替换 | 瞬时 | 瞬时：几十处文本同时补间会卡且无意义 | — | 无 |
| 主题 / 主题色切换 | 全窗口配色 | 瞬时：`data-theme-switching` 在写属性期间禁用所有 transition，两帧后移除 | 瞬时；不能变成整窗 150ms cross-fade | — | 禁用过渡两帧 |
| 计数（空间 tabs、队列） | 数字变化 | 瞬时（部分 `tabular-nums`） | 瞬时；数字不滚动 | — | 无 |
| agent 状态文字 / dot | idle→running→error | 文字色 ↑150；dot 色 ↑150 + pulse；reduced 停 pulse | 颜色 + 节奏解释"在动" | 是 | 8px dot opacity |
| 工具状态文字 | running→done/failed | 颜色 ↑150 | 颜色 + 文字 | 是 | 无 |

## 4. 按下 / 悬停

| 表面 | 状态变化 | 现状 | 应该是什么 | 可打断 | 性能风险 |
| --- | --- | --- | --- | --- | --- |
| 全部 button 四态 | rest / hover / press / disabled | transform 150，press 80 + `scale(.97)`，颜色/背景/边框/filter 150，disabled 0.4 opacity | 80/150 一套；disabled 单一 opacity | 是 | 颜色仅在小控件上 |
| switch | 开 / 关 | 轨道颜色 150，knob 位移 150 | 150 跟手 | 是 | transform |
| 地址栏 / composer | focus | 边框 180 | 180 | 是 | 单线 |
| 侧栏标签行 | hover / active / selected | 背景 150；active/selected 瞬时色变也在 150 内过渡 | 150 | 是 | 背景仅 1–2 行变化 |
| 新标签页行 | hover / 键盘高亮 | 背景 150 | 150 | 是 | 无 |
| 书签 / 下载 / 历史链接 | hover | 150 颜色/背景 | 150 | 是 | 无 |
| 输入控件 focus | focus | 多数无 focus 样式 | 应统一 focus 边框；属设计缺口，不是动效 | — | **未覆盖** |
| 禁用控件 | hover | 原因 tip 2s 后出现；无抖动 | 文字解释，不抖 | — | 无 |

## 5. 加载 / 完成 / 出错

| 表面 | 状态变化 | 现状 | 应该是什么 | 可打断 | 性能风险 |
| --- | --- | --- | --- | --- | --- |
| 模型请求 | 开始 / 流式 / 结束 | dot pulse + 状态色；回复块进 rise；无骨架 | 节奏表示在跑；块出现有来源 | 是 | 1 个 opacity loop |
| 市场拉取 | loading / 完成 / 失败 | 按钮 disabled + 文案；失败文字瞬时 | 文案可 fade ↑120；无 skeleton | — | 无 |
| 翻译 | 请求 / 完成 | 独立页面重载 | 页面级瞬时 | — | 无 |
| 导入 | 扫描 / 应用 / 完成 | 步骤内容瞬时替换 | 应 fade ↑120（**未覆盖**） | — | 无 |
| 书签 / 历史读写 | 成功 / 失败 | toast；页面 notice | toast 进/出已覆盖；notice 瞬时 | 是 | 无 |
| 调度添加 / 删除 | 成功 / 失败 | 行增删 rise；toast | 进 rise；删除即时 + undo | 是 | 无 |
| 失败提示 | 出现 | agent-error / chat-error / pin-note / tab-error fade ↑120 | 120 fade；不震动（长列表会抖） | 是 | 单行 |
| 页面卡死 | 出现 | hang bar fade ↑120 | 120 fade | 是 | 单行 |

## 6. 页面切换

| 表面 | 状态变化 | 现状 | 应该是什么 | 可打断 | 性能风险 |
| --- | --- | --- | --- | --- | --- |
| 设置 / palette / Quick Look | 开 / 合 | 见第 1 节 | 层进；关闭瞬时或原生收缩 | 是 | 单层 |
| 空间 / profile 切换 | 整窗内容替换 | 行 slide；页面 native 瞬时；无 crossfade | 行有来源；页面不闪 | — | 无 |
| 标签切换 | 页面 view 替换 | 原生瞬时 | 参考实现的三层 transition stage 未采用（需三层快照） | — | **已知未覆盖** |
| 新标签页 | 打开 | 页面加载；行 hover 150 | 页面级不做入场 | — | 无 |
| 错误页 | 打开 | 页面加载 | 页面级瞬时 | — | 无 |

## Applied (what changed in this lane)

- `styles.css`: five duration tokens + two curves + `--motion-hold`/`--motion-pulse`/`--motion-off`;
  global reduced-motion block; control transitions unified; entrance keyframes and the layer/row/
  notice rules; `motion-live` gate so the first paint does not animate fifty rows.
- `shared/motion.ts` + `quick-look-view.ts`: the card arrives on the slow tier and leaves on the
  base tier, follows the system reduced-motion setting, and the page scrim fades in and out.
- `toast.tsx`: transition-based entrance and exit, removed on the `opacity` `transitionend` (so reduced
  motion takes the same path), with a timer backstop when leaving is requested before any frame.
- `motion-live.ts` + `chrome.tsx` + `settings.tsx`: the first-paint gate, shared by the sidebar and
  the settings dialog.
- `context-menu.tsx`, `chrome.tsx`: the menu's class; favicon keyed remount.
- Internal pages (`index.ts`, `bookmarks-page.ts`, `downloads-page.ts`): motion tokens and the
  reduced-motion floor; 150ms hover on rows, actions and links.

## Review fixes (deepseek-v4.1-flash, second pass)

1. **Theme/accent switch could cross-fade the window.** `applyAppearance` now brackets the palette
   writes with `data-theme-switching` and removes it after two frames; the stylesheet disables
   every transition while it is present. Tested through the real apply path with an injected
   scheduler.
2. **Row release was 180ms.** The row's `transform` transition is `--motion-hover`; only the fade
   uses `--motion-base`. Press-down stays `--motion-instant`.
3. **Every message animated on a restored transcript.** `message-arrival.ts` remembers the chat and
   its ids: first observation and chat switches are history, appended ids get `message-enter`.
   `.message` no longer has an unconditional animation.
4. **Exit curve and panel tier disagreed with the contract.** `.toast.leaving` uses
   `--motion-ease-in`; `.agent-panel` uses `--motion-slow` like `docs/motion.md` says.
5. **Reduced motion had no end-to-end proof.** `--motion-off` must be exactly `1ms` (>0), and
   `npm test` runs `motion-probe --check toast` in headless Chrome: under emulated reduce the row
   is removed 18ms after insertion, duration 0.001s. (The third pass replaced this animation with
   a transition; the event is now `transitionend`, and the same `--check` covers it.)
6. **Interruption races had no regression guard.** Quick Look's phase rules now live in
   `shared/quick-look.ts` (`quickLookClosePhase` / `quickLookSettlePhase`); `animate` stops the
   previous timer and tags each step with a generation, so a close during the opening cannot leave
   two intervals writing bounds. The toast exit is scoped by toast id (`isToastLeaving`); the event
   is narrowed to the exit (`shouldDismissToast`, now the `opacity` transition).
7. **The hover number was not a hover.** The probe now dispatches trusted
   `Input.dispatchMouseEvent` moves across the visible rows and ends with one `.tab:hover` under
   the pointer; a continuous frame clock means driver round-trips are not counted as dropped
   frames.
8. **The probe swallowed errors.** The ready loop propagates evaluation errors, and the temporary
   directory is removed with retries whose failure is raised (or reported beside the primary error,
   never instead of it).

## Review fixes (deepseek-v4.1-flash, third pass)

1. **A theme switch guarded only some surfaces.** The probe now samples a tab, the address field, a
   new-tab row and a status dot; `--check theme` requires each to have a transition before, `none`
   while `data-theme-switching` is set, and the same transition back after.
2. **Reduced-motion exceptions were dead rules.** The block is last in `styles.css`; the quit fill
   and running dot carry `animation: none !important`; `--check reduced` reads computed styles
   (`animation-name: none`, every duration `0.001s`).
3. **A toast leaving during its entrance jumped.** The two keyframes became one transition with
   `@starting-style`; `.leaving` retargets from the on-screen opacity and removal is on the
   `opacity` `transitionend`, with a 400ms backstop. `--check toast` measures opacity before and
   after the interruption (`noJump`).
4. **Settings lists animated every row on open.** `useMotionLive()` and `.motion-live` now gate
   skills/market/extensions/permissions/adblock/profiles rows with transitions plus
   `@starting-style`; the test fails if any such selector keeps an unconditional animation.
5. **The change→token map was prose.** A table-driven test reads the declaration out of the rule
   that owns each change (press, hover, slide, fade, layers, toast exit, status loop) and fails when
   it stops using the token `docs/motion.md` names.
6. **A dead DevTools socket hung the probe.** `Cdp` rejects every pending call on `close`/`error`,
   rejects immediately when already closed, and times out each send at 15s.
7. **The probe printed numbers but could not fail.** It now computes per-scenario thresholds
   (p95 ≤ 20ms, >20ms ≤ 5% of frames, 0 long tasks), prints `failures`, exits 1, and
   `tests/motion-gates.test.ts` runs the full probe inside `npm test`.
8. **Cleanup could fail the suite for an OS lock.** Chrome sometimes still maps a dictionary file
   after its process tree exits; the probe now retries for ~10s and, if the lock remains, reports
   the directory and exits with the measurement result instead of throwing.

## Needs an owner decision

1. **Group collapse height.** Today the height change is instant and the chevron is a text glyph.
   Animating height reflows the whole list; a `scaleY` alternative distorts text. Proposal: keep
   instant, replace the glyph with a rotating SVG (↑120) — but the glyph is also a text label today.
2. **Closing rows.** Tabs close instantly, with undo. Should a closed tab collapse over 120ms? It is
   the highest-frequency list in the app; proposal: no, keep immediate.
3. **Toast countdown.** A 5s notice has no visible remaining time. A 1px progress line would explain
   the deadline but adds chrome; proposal: leave it out.
4. **Star pop.** Saving a bookmark currently explains itself with the mini-bar. A 1.15 scale pop on
   the star would add a second signal; proposal: only if the mini-bar is ever removed.
5. **Quick Look background scale.** The reference browser scales the page to 0.97 behind the card. Aster dims it
   instead. Matching it needs a second native view or a snapshot; proposal: keep the scrim until
   a native stage exists.

## Known gaps (not covered here)

- First-run import dialog: inline styles, no class; panel and step changes are instant.
- Group chevron: text character swap, no rotation.
- CPU banner: no motion and it references `--surface-2` / `--line`, which the palette does not
  define. That is a pre-existing colour defect, not a motion one; flagged, not changed.
- Reader, translate, activity, error and unknown-address pages: static documents, hover still
  snaps. Same treatment as bookmarks/downloads is possible, not done.
- Inputs other than the address bar and composer have no focus-state rule.
- No numbers, text, theme, language or page views are tweened — deliberate (see `docs/motion.md`).
- Quick Look's two controls appear at settle without a fade: they are native views and have no
  opacity of their own.
- The real Electron window was not run in this lane (memory constraint); all numbers are the
  headless probe's, which is a lower bound. The coordinator's on-window pass is the remaining
  verification.

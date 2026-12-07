# Settings pane 精修（2026-12-07）

审查标准：仓库根 `DESIGN.md`；动效词汇：`docs/motion.md`。
截图：Aster 真窗口 CDP `Page.captureScreenshot`（1920×1040），pane 切换走 `.settings-nav-item[i]`。
脚本：`scripts/settings-audit.mjs`（before/after 截图）、`scripts/settings-audit-dom.mjs`（计算样式与几何审计）。

## 发现项与修复对照

| # | 违反的设计规则 | 证据（文件:行） | 修复 |
|---|---|---|---|
| 1 | 禁止卡片套卡片 | `settings.tsx:347` 外层 `SettingsCard` + `AppearancePane` 自身返回 `SettingsCard`（`settings.tsx:219`），实测内容左缘多缩进 24px | 去掉外层包装，常规 pane 第一个卡与其余卡同一条 24px 栅格 |
| 2 | 控件必须落在 token 体系（圆角/字阶/中性色） | `default-browser-settings.tsx:74`、`update-settings.tsx:63`、`mcp-settings.tsx:98`、`clear-data-settings.tsx:123` 的按钮无 class：浏览器原生 16px 字、2px 黑边、0 圆角 | 改用 `.ghost` / `.primary` / `.danger`：13px·600、8px 圆角、36/34px 行高 |
| 3 | 禁止解释性副标题 | `update-settings.tsx:53`（版本长句）、`import-settings.tsx:19`（浏览器列表说明）、`remote-settings.tsx:160`（远程访问长段） | 版本改为「当前版本」行 + tooltip；导入、远程说明移入标题 tooltip |
| 4 | 错误文案不得裸露、须有入场动效 | `default-browser-settings.tsx:65` 的 `.hint`（单行省略）直接显示「读不出系统默认浏览器」 | `.settings-dialog .settings-error`：`--danger-wash` 底 + `--danger-text` 字、8/12 内边距、8px 圆角、`motion-fade` 120ms；实测对比度 6.22:1 |
| 5 | i18n 文案重复字段名 | `messages.ts:241` 状态「读不出系统默认浏览器」+ 按钮「打开系统设置」在默认浏览器区域重复「系统」 | 状态改为「读不出默认浏览器」；`notDefault` 同步收短为「Aster 现在不是默认浏览器。」，en 同步 |
| 6 | 布尔设置应是开关，不是拉伸的输入框 | `provider-settings.tsx:92`、`agent-models-settings.tsx:111` 的 checkbox 被 `.field input` 拉成 240×36 灰底输入框 | 改用 `Toggle`（与「Agent 面板」同一控件） |
| 7 | 清空数据列表的勾选框不得变形 | `clear-data-settings.tsx:104` 的 checkbox 实测 345×37、`--wash` 底 | 全局 `input[type='checkbox']` 16×16、4px 右距、透明底；实测清空行恢复为 16px 方框 |
| 8 | 原生控件也须落在字阶/圆角体系 | 路由 textarea 为原生 2px 内边距、0 圆角、16px 字 | `.settings-pane .field > textarea`：8/12 内边距、8px 圆角、13px/1.5、`--wash` 底、垂直可调 |
| 9 | 正文 12–13px / 标题 600 | adblock 行标签 16px、技能 tab 16px | adblock 行 13px；技能 tab 13px，active 600 |
| 10 | 保存反馈属于「刚发生的时刻」，不是常驻状态 | 各 pane 的 `已保存` 布尔量永久为真；keybinding 用手写 2.5s 定时器无退场 | `SavedNotice`（`setting-controls.tsx:47`）：2.2s 后走 `useExitPresence` + `motion-leave` 退场；入场 `motion-fade` 120ms；5 个 pane 共用 |
| 11 | 错误条入场 | `.chat-error` 无动效 | 统一加 `motion-fade` 120ms；settings 内错误改用 `settings-error` 样式行 |

保留不动：pane 切换 `motion-rise fast`、switch knob 滑动、全局 `button:active scale(.97)`、导航 hover/active 过渡、原生 select、tabular-nums。

## 门禁

- `npm run typecheck`：绿。
- `npm test`：1889 tests / **1888 pass / 0 fail / 1 skip**。
- `node scripts/check-tokens.mjs`：0 violation。
- 随代码登记的基线：`TRANSLUCENT_PAIRS 92→93`（新增 `.settings-error` 的 danger-wash）、`UNJUDGED_HEIGHT_RULES 73→75`（checkbox 两个 16px 高度规则）、`MOUNTED_TWICE` 里 `Toggle 5→7` 并登记 `SavedNotice 5`。

## 截图

`before-*.png`（修复前，packaged 窗口）/ `after-*.png`（修复后，本 worktree 构建）：

| pane | before | after |
|---|---|---|
| 0 常规 | `before-0-常规.png` | `after-0-常规.png` |
| 1 浏览 | `before-1-浏览.png` | `after-1-浏览.png` |
| 2 智能体 | `before-2-智能体.png` | `after-2-智能体.png` |
| 3 个人配置 | `before-3-个人配置.png` | `after-3-个人配置.png` |
| 4 隐私与权限 | `before-4-隐私与权限.png` | `after-4-隐私与权限.png` |
| 5 登录状态 | `before-5-登录状态.png` | `after-5-登录状态.png` |
| 6 扩展 | `before-6-扩展.png` | `after-6-扩展.png` |
| 7 技能 | `before-7-技能.png` | `after-7-技能.png` |
| 8 快捷键 | `before-8-快捷键.png` | `after-8-快捷键.png` |

像素对照（同尺寸 1920×1040，pane 区域近黑像素，来自原生 2px 边框）：常规 1078→33、浏览 2202→16、智能体 1712→26、个人配置 1416→200、隐私 973→136、快捷键 1507→39。

DOM 审计（`scripts/settings-audit-dom.mjs`）最终结果：9 个 pane 均 `nestedCards=0`、`unstyledButtons=[]`、`clipped=[]`；字重只有 400/600，字号只有 12/13px；无新增阴影；无横向溢出。

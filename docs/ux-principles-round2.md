# Aster UX 审查 · 第二轮

审查对象：第一轮之后新增的表面（多引擎/模型菜单、扩展框架、Profiles、Skills 市场与建议、Quick Look、翻译、Remote access、撤销 toast、favicons）以及全部旧表面。

方法：逐文件阅读 renderer / main / shared 的用户可见路径；`npm run typecheck` 与 `npm test` 作为每步门槛。未启动 Electron 实例，所有视觉与后台时序结论标注为未验证。

基线（本 worktree 恢复后）：typecheck 绿；测试 1502，pass 1501，fail 0，skip 1。任务书写的 1459 是较早基线，当前分支已增长。

## Findings（修复前 → 修复后）

| # | 表面 | 违反 | 修复前 | 修复后 | 影响文件 | commit |
|---|---|---|---|---|---|---|
| F1 | 会话列表、首启向导、扩展安装权限卡 | 1、9 | 三处都是全窗口 DOM overlay，但只有 palette/settings 在 `MODAL_FLAGS` 里；页面是原生 `WebContentsView`，盖在 DOM 上，三个新弹层被网页遮住 | 三个 `*Open` 标志进 store 与同一 `modalOpen` 表达式；layering gate 改判为 modal | `store.ts`, `first-run.tsx`, `extension-install-prompt.tsx`, `tests/modal-layering.test.ts` | `93959a2` |
| F2 | 设置、会话列表、扩展权限卡 | 5、6 | palette/右键菜单/证书面板/查找栏都能 Esc 关闭，这三个新弹层不能 | 设置与会话列表 Esc 关闭；设置内改名编辑器先吃掉 Esc；扩展权限卡 Esc = 取消（未回答即拒绝） | `settings.tsx`, `profiles-settings.tsx`, `agent-panel.tsx`, `extension-install-prompt.tsx` | `c9729e5` |
| F3 | 扩展设置 | 8、9 | “移除”一按即卸载并删掉扩展数据；扩展支持未启动时两个安装按钮变灰且无理由 | 移除改为两段式（第二次说出扩展名）；按钮通过 `data-disabled-reason` 说明不可用原因 | `extensions-settings.tsx`, `messages.ts` | `388671a` |
| F4 | 已关标签撤销、已删定时任务撤销 | 5、6 | 两处 undo 丢弃结果：恢复失败时 toast 已消失，标签/任务没回来也没有一句话 | 都走 `undoOrReport`；标签恢复失败会把标签放回关闭栈，使 Retry 仍有东西可重试 | `command-palette.tsx`, `schedule-view.tsx` | `3fa7a09` |
| F5 | 会话内技能卡（保存/编辑/撤销、回复下方 offer） | 5、9 | 失败时显示后台英文错误，中文界面里出现英文句子 | 使用目录里早已存在的 `suggestions.*Failed` 四句 | `agent-panel.tsx` | `d4a3587` |
| F6 | 地址栏技能建议 | 2、6 | “运行”吞掉 prompt 的 rejection（无模型时什么都不发生）；且先把 offer 标记为已展示，失败后建议再也不出现；sparkle 的 aria-label 写“存为技能”但卡片只有“运行/不用” | 先运行、接受后才标记已展示；失败给 toast；sparkle 改叫“技能建议”；运行中禁用 | `chrome.tsx`, `messages.ts` | `d903207` |
| F7 | 技能录制保存 | 2、9 | 名字留空时把占位文案“给这个技能取个名字”原样写成技能名，且随界面语言变化 | 名字为空时保存禁用并给出理由；写入的是实际输入 | `skill-recorder-panel.tsx`, `messages.ts` | `c2ff3d1` |
| F8 | 侧栏工具栏“固定一个动作” | 3、9 | 菜单静默截断到 12 个动作，其余动作永远无法固定；取消固定只能右键且没有任何提示 | 菜单显示全部动作（CSS 已可滚动）；按钮 tooltip 写出右键取消固定 | `sidebar-toolbar.tsx`, `messages.ts` | `58d8cd3` |
| F9 | 标签悬停预览 | 9 | 截图返回空时卡片一直停在“预览中…”，像马上会出现 | 增加失败态“这一页暂时无法预览” | `peek.tsx`, `messages.ts` | `512c884` |
| F10 | 文案 | 9 | CPU 横幅说“占用全部处理器”（实际是一个核心）；`在看过中找` 缺主语；中文 effort 夹英文；“流程”与“技能”两种叫法 | 五句按行为改写 | `messages.ts` | `88a6976` |
| F11 | 设置里的失败提示；定时任务开关 | 5、9 | Profiles / 站点权限 / 广告拦截 / 定时任务的失败都用灰色 `*-status`，和“读取中/成功”同色；开关失败显示“没删掉” | 失败统一 `chat-error` + `role=alert`；新增 `schedule.toggleFailed` | `profiles-settings.tsx`, `permissions-view.tsx`, `adblock-settings.tsx`, `schedule-view.tsx`, `messages.ts` | `641b1f4` |
| F12 | Agent 面板 composer / 会话列表 | 5、6、9 | 市场新加的技能不进 composer 下拉，直到下一条消息；新建会话、切到别的会话、引用当前标签变灰都没有理由 | 设置关闭时重读技能；三个禁用控件补 `data-disabled-reason` | `agent-panel.tsx` | `93e6400` |
| F13 | 设置里的外链（市场来源、更新 feed） | 5（并含安全） | `target="_blank"` 由 Electron 默认开出第二个 `BrowserWindow`，继承 shell 的 `webPreferences`（含 preload），远端页面拿到 `window.aster` | shell 拒绝新窗口，http(s) 地址改用 `browser.createTab` | `src/main/index.ts` | `ba851df` |
| F14 | 回复下方 offer vs 地址栏 offer | 5 | 同一“不用”决策，一处是裸 ×，一处是文字按钮 | 两处都用 `suggestions.dismiss` 文字按钮；删掉只服务 × 的 CSS | `agent-panel.tsx`, `styles.css` | `674dc16` |
| F15 | 扩展安装结果 | 5、9 | 安装成功与“包损坏”共用灰色状态行 | 失败码走 `chat-error` + `role=alert`，成功保留状态行 | `extensions-settings.tsx` | `8f6cc5f` |
| F16 | Quick Look 控件 | 6、9 | 控件提示写“在新标签页中打开（Ctrl+O）”，键盘规则只认 Esc/Ctrl+W，Ctrl+O 无效 | `quickLookKey` 返回 `close/promote`，view 在 Ctrl/Cmd+O 上 promote；测试补两例 | `shared/quick-look.ts`, `main/quick-look-view.ts`, `tests/quick-look.test.ts` | `5bf4ee8` |
| F17 | 空间菜单 Profile › | 9 | 提示说“切换配置文件会…”，动作实际是把这个空间移到另一个配置文件 | 改成“换配置文件会按新配置文件的登录状态重新打开这个空间的页面” | `messages.ts` | `f455353` |

## 待定（需要 owner 决策，未擅自改）

1. **开关形态四套**：行为设置是双选 `<select>`，广告拦截与扩展是 checkbox，定时任务是 `role=switch`。统一成一种需要新的共享控件与样式，属于设计系统决定。
2. **排队消息不能收回**：运行中的排队项只有“立即发送”，不能编辑或撤回（违反“再按能收回”）。需要 main 增加出队/改文案的通道。
3. **共享 action 表与后台文案只有中文**：`shared/actions.ts` 的 label、应用菜单、主进程 OS 通知、activity-store 的运行错误都绕过 renderer 目录。整表 i18n 是跨进程改动。
4. **行为设置的路由帮助文案**仍是中文：`tests/i18n-catalog.test.ts` 明确把它列为“需要富文本翻译器”的例外，不是遗漏。
5. **配置文件可重名**：设置页与空间菜单都按名字显示，重名后“配置文件 › 名字”无法区分。需要 store 拒绝重名或显示 id 后缀。
6. **更换远程密钥一按即断开所有远端 agent**：可恢复，但会打断远端工作；是否两段式由 owner 定。
7. **翻译选中的文字被放进 `aster://translate?...text=`**：文本会随标签 URL 进入历史/会话恢复；与“选中文本从不过桥”的注释不一致。需要另设不落 URL 的传递方式。
8. **分组操作只能右键**：组头是 `div`，没有 tabindex，改名/改色/解散不可键盘到达。
9. **TabRow 的可交互子元素**：`span[role=button]`（接管/关闭）嵌在 `<button>` 里；鼠标可用，键盘与读屏不可达。
10. **SpacesBar 写入失败静默**：切换/改名/删除/新建的 await 没有 catch，磁盘写失败时按钮无回应。
11. **SelectionSettings 恢复失败、工具栏持久化失败静默**：两处 `.catch(() => undefined)`。
12. **“已关闭选择工具条的站点”空块常驻**：符合“恢复入口要能被找到”，但也符合“此刻没用的不出现”的反面；保留现状，等产品决定。
13. **activity 页的模型提示**在 `activity-page.ts` 内联中英两段，未进 `page-copy.ts`。
14. **`adblock.unwired`** 文案已过时（拦截已接网络层），但该键当前无人调用。

## 已知未验证面（layer-2）

未运行 Electron（内存约束由 coordinator 统一验证）。以下只做了源码/单测层证明：

- F1 三处 overlay 的实际遮挡与隐藏时序（尤其首启向导在 browser 初始化前设置标志的边界）。
- F2 设置内各输入框（改名、快捷键捕获）与 Esc 的真实焦点行为。
- F3 扩展移除两段式与真实卸载后的数据状态。
- F4 undo 失败路径（需要制造 store 写失败）。
- F6 无模型时地址栏“运行”的 toast。
- F7 录制保存后的文件名。
- F8 工具栏菜单在真实高度下的滚动与右键取消固定。
- F9 真实标签截图失败时的卡片。
- F13 `target="_blank"` → 新标签页（含 preload 隔离）。
- F15 安装失败码的实际颜色与读屏播报。
- F16 Quick Look 卡内 Ctrl+O。
- 全部颜色/间距类改动的视觉结果。

## Commit 列表

`93959a2` F1 · `c9729e5` F2 · `388671a` F3 · `3fa7a09` F4 · `d4a3587` F5 · `d903207` F6 · `c2ff3d1` F7 · `58d8cd3` F8 · `512c884` F9 · `88a6976` F10 · `641b1f4` F11 · `93e6400` F12 · `ba851df` F13 · `674dc16` F14 · `8f6cc5f` F15 · `5bf4ee8` F16 · `f455353` F17

# 会话分层方案（只出方案，不实施）

> 状态：**方案**。本文不含任何代码改动，`git` 里没有配套 diff。
> 目的：把「网页内容」和「应用界面」放进不同的 Electron session（分区），并让特权 IPC 只接受自家界面的调用。
> 约束：迁移做错会把用户已登录的站点全部踢下线。所以本文的重心是**步骤的可回滚性**和**风险的可观测性**，不是收益。

---

## 0. 一句话结论

今天应用外壳和所有网页**共用一个 session**。分层本身不难，难的是**迁移**：cookie 存在旧分区里，切分区等于换了一个空浏览器。
因此建议：**新装直接分层；老用户走"复制而不是搬走"的迁移；旧分区数据保留到用户确认后再删。** 全程可由一个设置项回退。

---

## 1. 现状（全部是量出来的，不是印象）

| 事实 | 位置 | 含义 |
| --- | --- | --- |
| 外壳 `BrowserWindow` 没有 `partition` | `src/main/index.ts:82-98` | 走 `session.defaultSession` |
| 网页 `WebContentsView` 也没有 `partition` | `src/main/browser-manager.ts:183-192` | **和外壳同一个 session，同一份 cookie/cache/存储** |
| 隐私标签单独分区 | `browser-manager.ts:1136` `session.fromPartition('aster-private', { cache: false })` | **无 `persist:` 前缀 ⇒ 纯内存**，这是隐私标签成立的唯一机制 |
| 权限 handler 按 session 装 | `index.ts:208` `session.setPermissionRequestHandler(...)` | 注释明写：装在一个 session 上等于第二个分区绕过去 |
| 代理按 session 装 | `index.ts:146-152`，作用于 `defaultSession` 与 `privateSessionFor()` | 同上，分层后必须补装 |
| 网页视图**没有 preload** | `browser-manager.ts:184-191` | 特权 IPC 的边界目前**只靠这一条结构事实** |
| **没有任何 IPC handler 检查调用者** | `senderFrame` / `event.sender.id` 全仓 0 命中 | 即"只认自家界面"这件事**今天没有被检查过**，只是"网页拿不到 ipcRenderer" |

**这张表里最重要的一行是最后两行。** 因为它们意味着：分层解决的是"网页的数据和应用的数据分开"，而**不解决**"谁能调 IPC"。两件事必须一起做，但它们的风险完全不同。

---

## 2. 目标模型

```
persist:aster-shell     应用界面（自带 UI、aster:// 内部页）
                        · 不含任何网站 cookie
persist:aster-web       网页内容（所有普通标签）
                        · 用户的登录态都在这里
aster-private           隐私标签（保持现状：无 persist: 前缀，纯内存）
                        · 与上面两者都不同源，且不落盘
```

三条不变量（改这个设计的人要保住）：
1. **隐私标签永远不 `persist:`**。今天它成立靠的是"少写了一个前缀"，迁移时最容易"顺手补上"。
2. **权限与代理 handler 必须装到每一个 session**，包括将来新增的。缺一个就是安全回退，而且症状是"某些站点的摄像头能悄悄打开"。
3. **特权 IPC 只认外壳的 `webContents.id`**，不认 URL 前缀。URL 可以伪造，`id` 不能。

---

## 3. 迁移步骤（每步都能单独回退）

### 阶段 0 · 先加护栏（不动任何行为）
- 加设置项 `sessionLayout: 'shared' | 'split'`，**默认 `'shared'`**（即今天的行为）。这一步上线后用户看不出任何变化。
- 把 session 的获取收成一个函数：`webSessionFor(layout) → Session`。所有网页视图只准调它。
- **验收**：`sessionLayout` 为 `shared` 时，标签能开、能登录、隐私标签仍不落盘。三层证据里第 3 层要真窗口。

### 阶段 1 · 新装用户走新布局
- 首次启动（`userData` 里没有旧数据）时 `sessionLayout = 'split'`。
- 老用户仍然 `shared`，一行代码的差别，零迁移风险。
- **验收**：清空 `%APPDATA%\aster` 重启 → 网页落在 `Partitions/aster-web`，外壳落在 `Partitions/aster-shell`；登录一个站点，重启后仍在登录态。

### 阶段 2 · 老用户迁移（**唯一有真实风险的一步**）
前提：`session.cookies.get({})` 能读出旧分区全部 cookie。分三步，每步幂等：

```
2a  启动时（在任何网页视图创建之前）读 defaultSession 的 cookie 清单
2b  写进 persist:aster-web（逐条 set，失败计数并上报，不中断启动）
2c  写一个迁移标记文件 `session-migration.json`，记录 { doneAt, cookiesCopied, failed }
```
- **搬 cookie 不改 localStorage / IndexedDB**：两者在磁盘上是 LevelDB 目录，运行中复制会得到半份数据。
  这是本方案**已知的功能缺口**：迁移后部分站点会"半登录"（cookie 在、localStorage 空）。必须写进发布说明，不能假装完整。
- **旧数据一个字节都不删**。这是回滚的前提。
- **验收**：在一台有登录态的机器上迁移，登录态保留的站点比例；把失败计数打进日志并显示给用户（"有 N 个站点无法迁移，需要重新登录"）。

### 阶段 3 · 清理（最后一个做，且要用户同意）
- 只在新布局下稳定运行若干个版本之后，才提供"清除旧数据"的入口；**默认不删**。

---

## 4. 风险表

| # | 风险 | 触发方式 | 后果 | 可观测信号 | 缓解 |
| --- | --- | --- | --- | --- | --- |
| R1 | **迁移把所有人踢下线** | 2b 失败 / 读不到旧 cookie | 用户以为"浏览器坏了" | 迁移后首个页面的登录态 | 复制不搬走 + 失败计数上报 + 一键回退 |
| R2 | **分区名写错**（漏 `persist:`） | 手误 | 变成内存分区，重启全丢，症状像"登录态随机消失" | 重启后 cookie 数为 0 | 分区名只在一处定义；启动时断言 `partition.startsWith('persist:')` |
| R3 | **handler 漏装到新分区** | 分层时只改了一处 | 权限/代理在新分区失效 —— **安全回退**，且悄无声息 | 摄像头/麦克风在新分区无需询问 | handler 安装收成一个函数，遍历 session 清单；加减 session 都走它 |
| R4 | **隐私标签被继承** | "顺手统一" | 隐私浏览落盘，最严重 | 磁盘上出现隐私数据 | 隐私分区名写成常量并加测试断言它**没有** `persist:` |
| R5 | **localStorage/IndexedDB 丢** | 2 阶段已知缺口 | 半登录状态 | 站点要求重新登录但 cookie 在 | 写进发布说明；不承诺完整迁移 |
| R6 | **内部页（`aster://`）失效** | 协议注册/内部页依赖 defaultSession | 新标签页空白 | 新标签页打不开 | 阶段 0 就把内部页挪到 shell 分区并在 `shared` 模式下也验证一遍 |
| R7 | **站点级设置找不到** | 权限/搜索模板按 origin 存，不受分区影响 | 影响小 | —— | 无需处理，仅记录 |

**修复优先级**：R3 和 R4 属于安全类，即使收益为零也必须做；R1 属于体验类，靠可回退压住。

---

## 5. 特权 IPC 只认自家界面

### 5.1 今天的状态
没有一条检查。边界是"网页视图没有 preload"，而这是**结构**，不是**校验**：将来任何一次"给网页加个 preload 用来做 X"都会静默打开缺口，且**没有测试会红**。

### 5.2 建议的形状
```ts
// 每个特权通道都必须经过这一层，不是"记得加检查"
function handlePrivileged(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isShellSender(event)) throw new Error('refused: not the shell')
    return fn(event, ...args)
  })
}
function isShellSender(event) {
  const win = mainWindow
  return win !== null && event.sender.id === win.webContents.id
}
```
- **为什么用 `webContents.id` 而不是 URL**：`file://` / `aster://` 前缀可以被 `senderFrame.url` 之外的路径伪造，`id` 是进程内唯一的对象身份。
- **为什么要有包装函数**：一个只写在文档里的检查，下一个人新加 handler 时会漏。包装函数让"漏"变成**编译期/测试期**问题而不是运行期问题。

### 5.3 配套的闸（建议交给做闸的人，不是我）
```
源码级：每个 `ipcMain.handle(` 的出现都必须来自 handlePrivileged 的调用点
        （允许清单：只有 handlePrivileged 内部那一次）
行为级：注入测试 —— 从一个网页视图的 webContents 调同一个通道，必须抛 refused
```
这两条里，**行为级那条才是真的**；源码级那条只是让漏写更早暴露。

---

## 6. 回滚

```
触发   阶段 2 之后出现无法接受的登录态丢失，或安全类风险（R3/R4）被证实
手段   设置项 sessionLayout ← 'shared'，重启
结果   回到今天的行为：网页继续用 defaultSession，旧数据一直在，所以 ⚠ 风险 0
代价   迁移期间写进 persist:aster-web 的新 cookie 会看不见（但那段时间短，且可再迁回）
判断   回滚不需要发版，只需要一个设置项 + 一次重启
```

**回滚能成立的全部前提是"复制而不是搬走"。** 一旦有人为了"干净"删掉旧分区，回滚就从"改个设置"变成"数据恢复"。

---

## 7. 需要 owner 拍的决定（不属于我能定的）

| # | 决定 | 选项 | 我的建议与理由 |
| --- | --- | --- | --- |
| D1 | 老用户是否自动迁移 | 自动 / 询问 / 不迁 | **询问**。切换会让人短暂"退出登录"，这一秒必须是他点过头的 |
| D2 | localStorage 半登录是否可接受 | 接受并写明 / 先做完整存储迁移 | **先接受并写在发布说明**。完整迁移要处理 LevelDB，风险和收益不成比例 |
| D3 | 旧数据何时删除 | 永不自动 / 用户手动 / N 个版本后提示 | **只在用户手动点的时候删** |
| D4 | 隐私标签是否也用 `persist:` | 否 / 是 | **否**（R4）。这不是取舍，是隐私标签的定义 |

---

## 8. 验收（三层证据，第三层只有 owner 能给）

```
第 1 层  文件里写了        —— 本方案本身
第 2 层  测试绿了          —— 阶段 0/2 的可测部分（分区名断言、隐私无 persist:、isShellSender 单测）
第 3 层  真窗口里看得见    —— 只有这一步能证明"迁移没把用户踢下线"
                              按：在一台本来登录着 3 个站点的机器上升级 → 重启 → 看那 3 个站点
                              应该看到：仍然登录（或明确提示"有 N 个站点需要重新登录"）
                              没发生：全部退出登录且没有任何提示 → R1 命中，立刻回滚
```

**本文所有"应该"都没有被验证过。** 本文是纸面方案，第 3 层一次都没做，因为迁移必须由能打开窗口的人实施和观察。

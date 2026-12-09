# Remote access

**状态：实现完成；typecheck 绿，`npm test` 1436 条 / 1435 过 / 0 红 / 1 跳过。**
真隧道未在测试里建立（不连外网）；本地 MCP 客户端经真实 127.0.0.1 端口验证了完整的权限裁剪与断开路径。

## 1. 链路

```
另一台电脑上的 agent ──https──▶ Cloudflare ──▶ cloudflared ──▶ 127.0.0.1:<port>/mcp ──▶ remote-tools
```

- 默认关闭；只有 Settings › Remote access 的开关能打开（`remoteAccess` 默认 `false`）。
- 打开时必须选一个 Profile：`NEW_REMOTE_PROFILE` 新建一个空 Profile（推荐，未登录任何站点），或选已有的——后者在 UI 上显示警告并需勾选确认。
- 端口从上次启动保留（`userData/remote/state.json`），被占用时回落到任意空闲端口；本机地址在 UI 上显示。
- 公网链接：`quick` 为每次启动变化的 `*.trycloudflare.com`；`named` 为你自己的命名隧道（token + 公网主机名），可放在 Cloudflare Access 后面。

## 2. 暴露面清单（安全模型）

**远端能做、且只能做的**

| 工具 | 约束 |
|---|---|
| `list_tabs` | 只列 `accessFor` 能通过的标签：本会话自己的 agent 标签 + 用户当前前台 active 的用户标签；`private` 和后台用户标签不出现 |
| `read_tab` | 必须显式 `tabId`；每次调用重新校验 Profile、非私密、网页地址和 `accessFor` |
| `screenshot_tab` | 同上 |
| `open_tab` | 只接受 `http:` / `https:` / `about:blank`；新标签落在选定 Profile，`owner/openedBy=external:<session-id>` |
| `navigate_tab` | 只操作本会话自己的 agent 标签；用户 active 标签可读但不可写 |
| `close_tab` | 只关闭本会话自己的 agent 标签；用户 active 标签可读但不可写 |

标签 id 是顺序、可猜的，所以边界不是“列表里没给你看”，而是**每次调用都重新查**（`remote-tools.ts` 的 `tabInProfile` 和 `tab-ownership.ts` 的 `accessFor`）。

一个 MCP 会话的 caller 是服务端签发的 `external:<mcp-session-id>`，不是客户端自报的 client name。grant 由用户在 Settings 里打开 Remote Access 并选定 Profile 产生，绑定该会话和 Profile；换 key、换 Profile、Disconnect all、关闭远程访问、24h 空闲和退出都会结束会话并调用 `releaseOwner`，其标签按 #49 规则转 user。外部 caller 没有 implicit active tab：`read_tab` 必须带 id；只有 Aster 窗口层面的前台窗口里、用户自己开的 active 标签算“用户指着这一页”，不是 OS 应用焦点。

**明确拒绝的**

- `list_skills` / `read_skill`（本机文件）、`fetch_page`（本机代发请求）、`confirm_action`（需要本机用户）、`mcp__*`（外部 MCP server 是任意的本机代码）、`js` / `site_run` / `sites_search`（若将来出现），以及任何未知工具——`REMOTE_TOOL_SPECS` 是允许列表，默认拒绝。
- 非 http(s) 地址：`file:` 读磁盘、`aster:` 进应用自身页面、`javascript:` / `data:` 是代码。已存在的非网页标签页（例如 `file:///etc/passwd`）既不出现在 `list_tabs`，也不能被 `read_tab` / `screenshot_tab` / `navigate_tab` / `close_tab` 使用——这一条比参考实现更窄。
- 参数里出现 `files` / `path` / `file`：即使当前没有上传工具，也不接受本地文件路径作为“副作用的入口”。
- 任何带 `Origin` 的请求（默认 `allowedOrigins` 为空）：网页不能经 DNS rebinding 访问本机端口；agent 不发送 Origin。
- `resources/*`、`prompts/*` 及其他方法：只有 `initialize`、`ping`、`tools/list`、`tools/call`、`logging/setLevel` 被应答。

**传输与密钥**

- `Authorization: Bearer <key>`，`crypto.timingSafeEqual` 定长比较；错误 key 5 次内免费，之后按秒指数退避（上限 5 分钟），并有 `Retry-After`。
- 最多 8 个并发会话；请求体上限 4 MiB；key 永不写日志。
- key 为 32 随机字节（base64url，43 字符），用 Electron `safeStorage`（系统钥匙串）封存于 `userData/remote/secrets`（0600），`settings.json` 只存 Profile/隧道等非机密选择。
- UI 默认隐藏：Show / Copy / New key 三个动作；更换 key 立即断开所有远端会话。
- 24 小时无认证请求自动关闭（设置项，默认 24；0 表示不自动关闭）；计时状态写在 `state.json`，请求到达即刷新。
- 隧道进程归 app 管理：Stop、换 key、关开关、换 Profile、退出 Aster 都会结束 cloudflared 子进程与会话。

**审计**

- 所有远端事件写入 `userData/audit-log.jsonl`（0600，一行一条）：`enabled` / `disabled` / `key-rotated` / `profile-changed` / `tunnel-started` / `tunnel-stopped` / `session-opened` / `session-closed` / `tool-call` / `tool-refused` / `auth-failed` / `origin-refused` / `idle-timeout` / `error`。
- 只记事件、工具名、客户端名和一句原因；不记参数（可能含页面里输入的密码），不记 key。

## 3. 与参考实现的差异

| | 参考实现 0.41 | Aster |
|---|---|---|
| 工具层 | BrowserMCP（`tabs_list`、`tab_observe`、`tab_act`、`claim_tab`…） | Aster 自己的浏览器工具（`list_tabs`、`read_tab`、`screenshot_tab`、`open_tab`、`navigate_tab`、`close_tab`） |
| Origin | 允许公网链接自身 origin（网页内客户端） | 默认拒绝一切 Origin；只允许 agent |
| `confirm_action` | 不在远端工具面 | 同样不暴露；远端无法在本机弹确认卡 |
| 会话上限 | 8 | 8 |
| 空闲关闭 | 1/8/24/72/0 小时，默认 24 | 相同 |
| 密钥 | safeStorage 异步 API | safeStorage 同步 API + 注入 codec（可测试） |
| 协议 | `@modelcontextprotocol/server` 的 Streamable HTTP transport | 自实现的最小 Streamable HTTP（JSON 响应；不发服务端 SSE 流） |
| 浏览器内“远端：…”dock | 有 | Aster 暂无 agent dock；`RemoteState.sessions` 与 Settings 状态行替代 |

没有引入任何新依赖；`package.json` 版本未改。

## 4. cloudflared 下载校验（`src/main/cloudflared.ts`）

1. 请求 `https://api.github.com/repos/cloudflare/cloudflared/releases/latest`。
2. 按 `platform` / `arch` 选 release asset（macOS 为 `.tgz`，Windows/Linux 为可执行文件）；不支持的平台直接 `unsupported`。
3. **必须**存在 `digest: "sha256:<64 hex>"`；缺失即 `unverified`，不运行。
4. 下载字节，计算 SHA-256 与 digest 逐字比较；不一致即 `mismatch`，不落盘。
5. `.tgz` 用自写的 ustar 解析取出 `cloudflared` 成员；取不到即 `mismatch`。
6. 先写 `*.download`，`chmod 0755`，再删旧文件并 rename；旁边写 `cloudflared.json` 记录 `{version, sha256}`。
7. 下次启动只有“磁盘文件哈希 == 记录哈希”才直接复用；被替换过的文件会重新下载。

失败以 `CloudflaredError.failure` 分类（`unsupported` / `unverified` / `mismatch` / `network`），Settings 显示一句人话。测试用假 fetch 覆盖了 digest 正确、digest 缺失、digest 不匹配、已校验文件复用、不支持平台五条路径，不连外网。

## 5. 验证

- `tests/remote-core.test.ts`：key 生成/轮换、封存文件不含明文、允许列表、URL scheme、snippet、24h 纯函数、cloudflared 命令行（token 只在环境变量）、tar/digest、审计日志。
- `tests/remote-server.test.ts`：真实 127.0.0.1 端口上的本地 MCP 客户端——401/403/404、工具列表裁剪、拒绝调用、Profile 越权、私密标签、会话关闭、限速。
- `tests/remote-access.test.ts`：完整编排——开/关、换 key、换 Profile、无法加密、24h 空闲（mock 时钟），并在真实端口上断言“远端只看到选定 Profile 的标签页”。
- `tests/remote-wiring.test.ts`：Settings 挂载、preload/main 通道、退出关闭、Profile 删除通知、允许列表内容。

**未验证（需要真机/真网）**：真实 Cloudflare 隧道与命名隧道、Cloudflare Access、打包后 safeStorage 行为、Settings 视觉层。测试只证明本机端口上的权限裁剪与生命周期。

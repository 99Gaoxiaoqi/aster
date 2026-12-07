# Aster

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey.svg)](#环境要求)
[![Electron](https://img.shields.io/badge/Electron-45-47848F.svg)](https://www.electronjs.org/)

Aster 是一个本地优先的桌面浏览器，内置一个在你旁边干活的 agent。

**浏览器的边界就是产品的边界**：标签页、历史和登录状态都在你的机器上。agent 是一个工具使用者，不是第二个鼠标——它只读取和操作你允许它看到的标签页，每个有后果的操作都会先弹出权限卡征求你的同意。

无账号、无云服务、无遥测。

## 核心设计

### 三进程隔离

```
┌─────────────────────────────────────────────────┐
│  Renderer（React）                              │
│  浏览器的"壳"：侧栏、地址栏、面板 UI           │
├─────────────────────────────────────────────────┤
│  Main（Node.js）                                │
│  浏览器本体：窗口、标签、会话、持久化、权限卡   │
├─────────────────────────────────────────────────┤
│  Agent（utility process）                       │
│  隔离运行：模型调用、工具执行、对话持久化       │
│  不能直接访问 DOM，只能通过 typed IPC 操作      │
└─────────────────────────────────────────────────┘
```

Agent 运行在独立的 utility process 里，与浏览器主进程之间只有一条 typed IPC 通道。它不能直接触碰 DOM、不能读取用户的浏览器会话、不能绕过权限卡。

### 标签所有权

每个标签页在任意时刻只有一个所有者：**你**或 **agent**。

- Agent 只能操作它自己打开的标签页（`agent: true`）
- 用户可以随时接管 agent 的标签页（接管后 agent 不再能操作它）
- 也可以交还给 agent（当前页面作为上下文带回去）
- 用户自己的标签页永远不会被 agent 静默拿走

### 权限卡

发送、发布、提交、支付、删除、上传——这些操作不是 agent 自己决定做的。Agent 会在执行前弹出结构化的权限卡，说清楚要做什么、对哪个页面、影响是什么。你确认后才执行。等待中的权限卡在页面变化时自动撤回。

### 站点自动沉淀

Agent 在某个站点上工作过后（≥4 次工具调用），后台模型自动将该站点的使用经验沉淀为技能笔记。笔记按六大标题组织：站点概览、页面地图、最佳方式、API 端点、数据位置、坑与注意事项。每行带确认日期，90 天未确认自动过期。

这意味着 agent 下次到同一个网站时，它已经知道怎么做了。

### 本地优先

无账号、无云服务、无遥测。标签页、历史和登录状态保存在本机 `%APPDATA%\Aster`。Agent 的模型 API 请求只包含你显式发送的对话内容和 agent 工具读取的页面数据。

## 截图

| 浅色 | 深色 |
|---|---|
| ![侧栏与 agent 工作中](docs/visual-review/sidebar-light.png) | ![侧栏与 agent 工作中](docs/visual-review/sidebar-dark.png) |
| ![Agent 面板](docs/visual-review/agent-light.png) | ![Agent 面板](docs/visual-review/agent-dark.png) |

## 功能

### 浏览器

- 原生标签页浏览（`WebContentsView`）
- 地址栏：URL 规范化 + DuckDuckGo 搜索降级
- 空间（Spaces）：每个空间独立的 cookies / 历史 / 书签 / 扩展
- 标签分组：创建 / 重命名 / 换色 / 折叠 / 拖拽
- 固定（Pinned tiles）：常驻侧栏顶部
- Quick Look：链接在浮层卡片中打开，可升级为标签
- 多选关闭 + 撤销
- 本地历史 + 书签
- Chrome 扩展：Web Store 安装 + 加载未打包 + .crx/.zip
- 页面翻译（整页 + 选中）
- 错误页（DNS / 断网 / 证书）
- 站点登录状态追踪

### Agent

- OpenAI Chat Completions 和 Anthropic Messages 双协议
- 多引擎：pi 引擎（内置）+ Direct（OpenAI/Anthropic 直连）+ Claude Code / Codex CLI（按可用性检测）
- 会话内切换引擎，对话延续
- 流式响应 + 有界工具循环
- 持久化对话 + 重启恢复 + 会话分支
- 从整个会话沉淀技能
- 运行中排队发送（立即发送会停止当前回复）
- 子 agent（delegate）：最多 3 个并行子任务

### Agent 浏览器工具

- `list_tabs` / `read_tab` / `screenshot_tab` / `open_tab` / `navigate_tab` / `close_tab`
- `confirm_action`（高危操作的显式确认）
- `list_skills` / `read_skill`（读取技能）
- `fetch_page`（公开网页文本读取，无 cookie，带 SSRF 防护）
- `web_search`（可配置搜索 provider）

## 快速开始

### 环境要求

- Node.js 22+
- npm 10+
- Windows 10/11（打包测试平台）

```powershell
npm install
npm run dev
```

首次启动时，打开 **Agent 设置** 并连接 provider：

- **OpenAI Chat Completions**：`https://api.openai.com/v1` 或兼容网关
- **Anthropic Messages**：Anthropic 兼容网关

在设置中选择协议、模型和 API key。密钥保存在本地。

## 命令

```powershell
npm run dev         # 开发模式
npm run typecheck   # TypeScript 检查
npm test            # 单元测试（node:test）
npm run build       # 生产构建到 out/
npm run start       # 运行生产构建
npm run dist        # 构建未打包应用
npm run dist:win    # 构建 Windows NSIS 安装包
```

## 数据说明

所有数据保存在本机 `%APPDATA%\Aster`。浏览器不会将浏览数据发送到远端服务。Agent 的模型 API 请求只包含你显式发送的对话内容和 agent 工具读取的页面数据。

## License

[MIT](LICENSE)

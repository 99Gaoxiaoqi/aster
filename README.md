# Aster

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey.svg)](#环境要求)
[![Electron](https://img.shields.io/badge/Electron-45-47848F.svg)](https://www.electronjs.org/)

Aster 是一个本地优先的桌面浏览器，内置一个在你旁边工作的 agent。浏览器是产品本位：标签页、历史和登录状态都保存在本机。agent 是工具使用者，不是第二个鼠标——它只读取和操作被允许看到的标签页，每个有后果的操作都会先征求你的同意。

无账号、无云服务、无遥测。

## 截图

| 浅色 | 深色 |
|---|---|
| ![侧栏与 agent 工作中（浅色主题）](docs/visual-review/sidebar-light.png) | ![侧栏与 agent 工作中（深色主题）](docs/visual-review/sidebar-dark.png) |
| ![Agent 面板（浅色主题）](docs/visual-review/agent-light.png) | ![Agent 面板（深色主题）](docs/visual-review/agent-dark.png) |

## 功能

### 浏览器

- 原生标签页浏览（`WebContentsView`）
- 地址栏支持 URL 规范化与 DuckDuckGo 搜索降级
- 后退、前进、刷新、停止、标签激活与关闭
- 用户标签与后台 agent 标签分开管理，agent 标签有数量上限
- 会话恢复（普通标签重启后还原）
- 本地历史：搜索、单条删除、两步清空
- 自定义 `aster://newtab` 起始页
- Chrome 扩展：支持加载未打包扩展和 Chrome Web Store 安装（通过 `electron-chrome-extensions` 和 `electron-chrome-web-store` 的补丁）

### Agent

- Agent 代码运行在 Electron utility process（与浏览器主进程隔离）
- OpenAI Chat Completions 和 Anthropic Messages 双协议
- 流式响应 + 有界工具循环的函数调用
- 持久化对话：稳定 ID、自动首条消息标题、重启恢复
- 高危操作（发送/发布/提交/支付/删除/上传）的结构化权限卡
- 仅低风险操作的按站点记忆，可在设置中清除
- 等待中的权限卡在页面变化时自动撤回
- 运行中的回复可停止
- Agent 面板展示文本回复、工具状态、参数、结果和截图

### 内置浏览器工具

- `list_tabs`
- `read_tab`
- `screenshot_tab`
- `open_tab`
- `navigate_tab`
- `close_tab`
- `confirm_action`
- `list_skills`
- `read_skill`
- `fetch_page`

Agent 只能读取或截图它的活动标签和自己的 agent 标签。它只能打开、导航和关闭自己拥有的 agent 标签。涉及发送、发布、提交、支付、删除或上传的操作会弹出显式的确认对话框。

### 站点技能（自动沉淀）

- Agent 在某个站点上工作过后（≥4 次工具调用），后台模型自动将该站点的使用经验沉淀为技能笔记，每行带确认日期，90 天未确认自动过期
- 笔记结构：Overview（站点概览）/ Page map（页面地图）/ How to（最佳方式）/ Endpoints（API 端点）/ Where the data is（数据位置）/ Pitfalls（坑与注意事项）
- 技能带 `inputs` 字段时，运行时以卡片形式收集输入后再执行
- 技能市场：从仓库拉取现成技能，搜索、安装、版本自动更新

### 标签管理

- 空间（Spaces）：每个空间独立的 cookies / 历史 / 书签 / 扩展
- 标签分组：创建/重命名/换色/折叠/拖拽
- 固定（Pinned tiles）：常驻侧栏顶部
- 多选关闭 + 撤销

### 其他

- 深浅模式 + 三主题色（跟随系统，可覆盖）
- 页面翻译（选中翻译 + 整页翻译，保留排版）
- F11 全屏、Ctrl+Q 长按退出、链接地址角标预览
- 命令面板（Ctrl+Shift+P）
- 设置分 pane 导航 + 搜索

## 从源码运行

### 环境要求

- Node.js 22 或更新
- npm 10 或更新
- Windows 10/11 用于打包构建。源码在 macOS/Linux 上应也能运行，但未做打包测试

```powershell
npm install
npm run dev
```

首次启动时，打开 **Agent 设置** 并连接以下 provider 类型之一：

- **OpenAI Chat Completions**：`https://api.openai.com/v1`、本地网关、或其他兼容服务器
- **Anthropic Messages**：Anthropic 兼容网关

在 Aster 设置中选择协议、模型和 API key。密钥保存在本地 Aster 设置中，只发送到该端点。

Aster 支持两种协议的流式响应和工具调用。

## 命令

```powershell
npm run dev         # 开发模式（Electron + Vite HMR）
npm run typecheck   # TypeScript 检查（main/preload + renderer）
npm test            # 单元测试（node:test，无额外依赖，不启动 Electron）
npm run build       # 生产构建到 out/
npm run start       # 运行生产构建
npm run dist        # 构建未打包的 Windows 应用到 release/win-unpacked
npm run dist:win    # 构建 Windows NSIS 安装包
```

## 数据说明

标签页、历史和登录状态保存在本机 `%APPDATA%\Aster`。浏览器不会将浏览数据发送到任何远端服务。Agent 的模型 API 请求只包含你显式发送的对话内容和 agent 工具读取的页面数据。

## License

[MIT](LICENSE)

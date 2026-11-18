# 底层 agent 用的是什么（Kaze vs Aster，2026-11-18）

## Kaze

**不是自己写的循环，是站在一个 agent SDK 上，再用一个引擎层把工具暴露给模型。**

```
@earendil-works/pi-coding-agent  1.5.2     ← agent 循环、会话管理、工具定义、扩展、子 agent 全在这里
@botiverse/oar                   0.103.0   ← 引擎层：把 Kaze 的工具用 HTTP + bearer 暴露给"引擎"（沙箱会话）
@jackwener/browsermcp            0.0.43    ← 外部 agent 通过 MCP 驱动这个浏览器
@modelcontextprotocol/server     2.3.1     ← MCP 服务端
```

`src/agent/` 里 40 个模块，按职责分：

```
循环与工具     host.ts · prompt.ts · browser-tools.ts · tool-guard.ts · sandbox.ts
模型与供应商   models.ts · model-list.ts · provider-models.ts · oauth-login.ts
多 agent       subagents.ts（子 agent）· engines.ts（可插拔引擎运行时）· engine-mcp.ts（MCP over HTTP）
能力扩展       web-search.ts · speech.ts（转写/朗读）· media-tool.ts · transcribe-tool.ts
知识与记忆     skills.ts · skill-suggest.ts · site-learning.ts · chat-history.ts
系统提示词     prompt.ts: **工具清单写在系统提示词里**，逐个名字 + 什么时候用
```

**系统提示词开头**（原文）：

> You are Kaze, an assistant built into the user's web browser.
> You can see the user's open tabs and act in the browser with your tools: list_tabs / read_tab /
> screenshot_tab / fetch_page / open_tab / download_video / media / transcribe …
> For anything interactive (clicking, typing, filling forms, multi-step navigation, extracting structured
> data), use the BrowserMCP tools (mcp__browsermcp__*): run JavaScript with the `js` tool against the
> `browser` / `Tab` API (observe → act → verify) …

⇒ **两条腿**：自己的一组原生工具（读页面/截图/下载/转写），加上 BrowserMCP 的 `js` 工具做任意交互。
"点击、填表、多步导航"这些**不在原生工具里**，而是交给 BrowserMCP 的脚本执行。

## Aster

**自己写的循环，直接打供应商的 HTTP 接口。**

```
src/agent/index.ts      循环 + 流式解析 + 工具调用 + 截图决策 + stop 预算
src/agent/mcp-client.ts 外部 MCP 服务器（stdio）
src/agent/chat-store.ts 会话持久化
src/agent/skill-catalog.ts  技能目录（只读）
src/agent/context-budget.ts 上下文预算
```

没有：agent SDK、子 agent、沙箱运行时、语音、web 搜索工具（我们只有 `fetch_page`）、
把"任意交互"交给脚本执行的通道、site learning、oauth 登录。

## 差距的一句话

```
Kaze   一个 SDK + 一个引擎层 + 一组原生工具 + BrowserMCP 兜住任意交互
Aster  一个自己写的循环 + 一组原生工具
⇒ 我们能做的"单步浏览器动作"已经不缺；缺的是**多步任意交互**（脚本执行）和**多 agent 协作**，
  而这两件都不是"再写几个工具"，是换一层地基
```

## 我的建议（不马上做，先说清楚代价）

```
① 接 BrowserMCP 的 js 工具（M-L）  —— 这一条补的是"任意交互"，收益最大
   Aster 已经有 external-agent-permissions.md 的方向，但要先把"允许脚本执行"这件事的权限模型定下来
② 子 agent（L）                    —— 等 ① 之后，因为子 agent 的价值在并行跑脚本任务
③ 换到 agent SDK（XL）             —— **不建议**：我们的循环已经带 stop 预算、截图策略、上下文预算，
                                      这些都是用真实缺陷换来的；换 SDK 等于把它们重做一遍
```
# 底层换成 pi-coding-agent

底层 agent 采用 `@earendil-works/pi-coding-agent@1.5.2`，并且是一次性替换：旧 `run()` 循环和
`ChatStore` 已删除，没有保留回退开关。

## 这次换的是什么，不是什么

```
换    agent 循环、工具定义与执行、会话与压缩、扩展机制、子 agent
不换  我们的边界：AgentHost ↔ utilityProcess ↔ RPC；渲染层看到的 state / 事件形状；停止预算；截图策略
```

`src/main/agent-host.ts`、`direct.ts` / `cli.ts` / `contract.ts` 三个 runner 的内部实现、浏览器工具实现、
工具表、消息队列 / send-now / stop-timeout / skill-write / background-turn 均保持原样。渲染层只新增
`ChatSummary.readOnly?` / `AgentState.chatReadOnly?` 两个可选字段，用来显示无法迁移的旧聊天。

## 现在的结构

```
src/agent/pi/sdk.ts              SDK 懒加载
src/agent/pi/session.ts          createAsterPiSession：noTools:'builtin' + customTools，DefaultResourceLoader，
                                 SessionManager 拥有 transcript，retry 关闭，pi compaction 兜底
src/agent/pi/tools.ts            把 Aster 工具表/MCP 工具包装成 pi ToolDefinition
src/agent/pi/tool-guard.ts       每个工具的顺序执行、超时和 abort 竞速，保证 stopWithin 2 秒预算
src/agent/pi/events.ts           AgentSessionEvent → Aster 行/状态的唯一翻译层
src/agent/pi/prompt-extension.ts 每轮重建 system prompt，并保持 40k 字符 / 60k token 上下文预算
src/agent/pi/bridges.ts          direct / claude-code / codex 的 streamSimple 桥
src/agent/engines/pi.ts          pi runner 的 ModelRuntime 实现（后台任务/delegate 用）
src/agent/pi/chat-sessions.ts    JSONL 会话存储（create/list/load/rename/delete/branch）
src/agent/pi/legacy-migration.ts 旧 chats/*.json → JSONL，校验、备份、只读回退
src/shared/pi-chat-projection.ts 无 SDK 依赖的纯投影，agent 与 main 共用
```

四个引擎（`pi`、`direct`、`claude-code`、`codex`）仍然可选，但所有对话运行都走同一个
`AgentSession`；direct/CLI 只通过 `streamSimple` 桥接，不再拥有自己的对话循环。

## 会话与迁移

- `chats/<id>.jsonl` 是唯一的对话真相，SDK `SessionManager` 负责追加消息与工具结果。
- 旧 `chats/*.json` 在 `configure` 时迁移：先写临时 JSONL、重新打开并逐行校验，成功后原子替换并把
  原文件备份到 `chats/legacy/<id>.json`；已有 JSONL 或备份的聊天跳过，重复执行幂等。
- 校验失败的旧聊天保留在列表中并标记 `readOnly`：可以打开查看旧消息，agent 拒绝继续运行/改名/分支/删除，文件永不删除。渲染层不新增组件，只读取可选字段 `chatReadOnly`。
- `aster.row` custom entry 保存 UI 元数据（显示原文、引用、技能卡、engine 标签、截图占位）；投影按
  `rowId` 去重，同一 `rowId` 的新 entry 原地替换。截图和工具结果图片在持久化时占位，避免把大图写进历史。
- `src/main/skill-suggestions.ts` 同时兼容新 `.jsonl` 与尚未迁移的顶层旧 `.json`，忽略 `legacy/` 备份。

## 停止、上下文与截图

- `stop()` 调用 `AgentSession.abort()`，并把 abort promise 纳入 `stopWithin` 的 2 秒预算；工具执行本身也被
  `tool-guard` 的 abort/timeout 保护，SDK 不会卡在永不返回的工具上。
- 每轮由 prompt extension 按现有 `context-budget` 重建上下文；SDK 的 compaction 只作为兜底，自动重试关闭。
- 截图策略与发送前图片处理保持原逻辑；模型可见图片由 pi `AgentSession.prompt(..., { images })` 传递。

## 验证

- `tests/pi-sdk-foundation.test.ts`：假 provider 证明同一 assistant 消息里的两个工具严格串行、永不返回的
  工具仍能在 2 秒内 abort、`setActiveToolsByName` 改变请求里的工具声明、SDK 事件映射为 Aster 行。
- `tests/pi-events.test.ts` / `tests/pi-bridges.test.ts` / `tests/pi-engine.test.ts`：事件持久化、桥接 runner、
  `ModelRuntime` 流式与工具调用。
- `tests/pi-chat-*.test.ts`：JSONL 存储、分支、投影、旧聊天迁移与只读回退、skill-suggestions 兼容。
- `tests/agent-loop-live.test.ts`：真实 RPC + 假 provider 走完 prompt → 工具 → 浏览器 → 模型 → idle。
- `tests/conversation-reset-live.test.ts`：四个会话切换和运行生命周期清空队列/错误/协商 effort/停止原因。

## 不做的

```
不接 SDK 的 TUI / 命令行界面     我们是浏览器，不需要终端 UI
不接它的项目信任机制             我们没有"项目"这个概念
不换 Electron 版本               与 SDK 无关，别混进同一次改动
```

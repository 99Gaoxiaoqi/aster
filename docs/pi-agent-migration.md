# 底层换成 pi-coding-agent（owner 决定，2026-11-18）

owner 原话：「底层我们就用 pi-coding-agent」。已装 `@earendil-works/pi-coding-agent@1.5.2`（与 Kaze 同版本）。

## 这次换的是什么，不是什么

```
换    agent 循环、工具定义与执行、会话与压缩、扩展机制、子 agent
不换  我们的边界：AgentHost ↔ utilityProcess ↔ RPC；渲染层看到的 state / 事件形状；停止预算；截图策略
```

**判据**：换完之后，`src/main/agent-host.ts` 的对外形状**一个字都不该改**。它是我们和 UI 之间唯一的契约，
改它就等于把"换地基"变成"改产品"。如果某个能力 SDK 没有（比如我们的 stop 2 秒预算），
就用扩展（Extension）实现，而不是在 host 里开洞。

## 为什么不是"重写"

我们循环里这几件是用真实缺陷换来的，不能丢：

```
stop 预算        stopWithin：2 秒内必须停住，否则界面永远显示"正在停止"
截图策略         decideScreenshot：什么时候值得把图发给模型（成本 vs 信息）
上下文预算       fitToBudget：超了要先压缩，不能靠服务端报错
聊天存储         ChatStore：wire message 形状与工具调用回放
```

**迁移顺序**（每一步都可独立回滚，且每一步都留旧实现在旁边跑测试）：

```
① 探针   src/agent/pi-probe.ts：只做"能建会话、能注册一个假工具、能拿到一次流式回复"
        —— 不需要网络，用假的 provider 接口；证明 SDK 在 utilityProcess 里能加载
② 工具   browser-tools 逐个改成 defineTool：list_tabs / read_tab / screenshot_tab / fetch_page / open_tab
③ 循环   prompt 走 SDK 的 session，事件翻译成我们的 AgentEvent（形状不变）
④ 留存   ChatStore 与 SDK 的 session 对齐；**不一致就以 ChatStore 为准**（历史在用户手里）
⑤ 删旧   旧循环删除，测试断言旧入口不存在
```

## 立刻要verify的三件事（第 1 层之前）

```
① ESM 在 utilityProcess 里能 import 吗（我们的 agent 子进程是 CJS 打包）
② 体积：装了 101 个包；打包后 app.asar 会变大多少（要量，不许猜）
③ 许可证：确认可以随产品分发（把它写进 docs/release-artifacts.md 的那套口径里）
```

## 不做的

```
不接 SDK 的 TUI / 命令行界面     我们是浏览器，不需要终端 UI
不接它的项目信任机制             我们没有"项目"这个概念
不换 Electron 版本               与 SDK 无关，别混进同一次改动
```
# 外部 agent 接入 spike（线 F）

**状态：只出方案 + 一次真连接验证。不合并、不接线、不动 `src/`。**

这份文档回答一个问题：**Claude Code / Cursor 这类外部客户端，能不能驱动 Aster 的标签？**
答案是"传输层可以，剩下的是权限决定"，而这个结论来自一个跑得起来的进程，不是一段推理。

---

## 1. 已经验证到哪一步（可复现）

```bash
node scripts/external-agent-spike.mjs --selftest
```

```
ok    initialize answers with a protocol version  [2025-06-18]
ok    the server names itself
ok    tools/list returns the three read-only tools  [list_tabs,read_tab,screenshot_tab]
ok    every tool declares an input schema
ok    list_tabs returns tabs and says they are canned
ok    read_tab echoes the tab it was asked for
ok    an unknown tool is an error, not an empty result  [unknown tool click]

transport verified: handshake, tool listing, tool calls, and an error path all work over stdio.
exit=0
```

**它证明了什么**

- MCP 的 stdio 帧（换行分隔 JSON）在我们自己的 `encodeMessage` 形状下走通：`initialize` → `notifications/initialized` → `tools/list` → `tools/call`
- 三个只读工具的形状（名字、描述、`inputSchema`）能被客户端完整读到
- **错误路径**：调一个不存在的工具回来是 `error`，不是空结果 —— 这一条是刻意验的，因为"静默成功"是这一轮反复出现的缺陷形状
- 客户端侧的超时：5 秒没有回音就报错，而不是等下去

**它没有证明什么**（这句话比上面那段重要）

- **工具没有碰到任何真实标签**。每条结果里都带着 `note: "spike-data: canned, not read from a running Aster"`
- 没有证明任何权限模型（谁来批准、批准什么、能不能只读）
- 没有证明在 Windows 上被别的客户端（Claude Code、Cursor）正确装载 —— 只证明我们的帧和协议是对的

**红过没有**：把 `tools/list` 改成只返回两个工具 →

```
FAIL  tools/list returns the three read-only tools  [list_tabs,read_tab]
1 check(s) failed.  exit=1
```

改回 → 全绿、exit=0。**这条注入是刻意的**：一个只会说 ok 的 spike，和一段 Markdown 没有区别。

---

## 2. 三条可选路径

| | 谁当 MCP server | 外部客户端怎么配 | 代价 | 风险 |
|---|---|---|---|---|
| **A 内嵌 stdio server** | Aster 自己（主进程里起一个 stdio server，或被 `--mcp` 参数唤起） | `command: <Aster 路径>, args: ["--mcp"]` | 要新增一个进程入口；Aster 必须支持"以 MCP 模式启动且不弹窗" | 客户端拿到的是**同一个用户权限**，没有额外边界 |
| **B 本地 WebSocket + 自建桥** | 桥进程（browsermcp 走的就是这条：扩展 ↔ 本地桥 ↔ MCP server） | 客户端配桥的命令 | 多一个进程、多一套协议、多一处需要鉴权的地方 | 桥是新的攻击面，且要自己维护版本兼容 |
| **C 本地 HTTP（streamable HTTP MCP）** | Aster 主进程内的 HTTP 端点 | `url: http://127.0.0.1:<port>/mcp` + token | 要设计端口发现与 token 文件 | 端口对整机可见；**必须** token，否则同机任何进程都能驱动浏览器 |

**建议 A**，理由是它与我们已有结构最贴合：`src/agent/mcp-client.ts` 已经是一个成熟的 MCP **客户端**，把它对称过来做一个 server 是加法而不是新体系；而 B 需要一个我们并不需要的扩展层（我们不需要借 Chrome，Aster 自己就有标签）；C 多一个常驻监听端口，对一个"默认不联网"的浏览器是负担。

**A 的关键约束**：`--mcp` 模式下不得复用用户正在运行的那个实例的数据目录（否则外部 agent 会驱动用户眼前的标签）。**必须开自己的 session 或明确要求用户授权当前窗口**，这一条是设计门槛，不是实现细节。

---

## 3. 权限模型（真正的工作量在这里）

外部 agent 与内置 agent 的差别不是能力，是**用户看得见谁在动手**。

```text
① 归属     外部 agent 开的标签一律 owner='external'，与 'agent'、'user' 三分类并列
           颜色/标记要与内置 agent 不同 —— 用户必须一眼看出"这是外面来的"
② 只读默认  初始能力只有 list_tabs / read_tab / screenshot_tab
           任何写操作（click / type / navigate）都要一次显式授予，且**按 origin** 授予
③ 一次性   授予在这条 MCP 会话内有效，会话结束即失效；不写进 settings.json
④ 拒绝有声音 被拒绝的调用返回 error 且带原因，不允许"返回成功但没做"
⑤ 审计     每次写操作进 activity-log（kind 已有四类，需要第五类 'external'）
```

①②③ 是产品决定，不是我能拍的。**⑤ 现在做不到**：`activity-log` 的四类里没有外部 agent 这一类。

---

## 4. 接线需要什么（给 Cindy 的一行）

```text
我要 aster:mcp:start，参数 (mode: 'stdio' | 'off')，返回 { running: boolean, protocolVersion: string }
```

**但先说清**：这条通道在"谁批准写操作"定下来之前**不应该存在**。把它先接上、再补权限，等于先开一扇门再想装锁。

---

## 5. 与 browsermcp 的关系（读过源码后的结论）

`D:\work\browsermcp`（v0.0.41）是一个 **Chrome 扩展 + 本地桥 + MCP server** 的三段结构：扩展负责与浏览器对话（因为浏览器扩展 API 在页面之外），桥负责把扩展的 WebSocket 翻译成 MCP 工具。

**我们能省掉整段扩展层**：Aster 的 `browser-manager` 已经在主进程里持有所有标签，不需要"从外面伸手进来"。这既是优势（少两层、少两处鉴权），也是**需要更小心的地方**：他们的每一层天然隔离了权限，我们的没有 —— 所以 §3 的模型不能省。

---

## 6. 下一步（按顺序）

```text
1  拍板：A 还是 C；外部 agent 的写权限是否默认关闭        ← owner / Cindy
2  加第五类归属 'external' 与它的视觉标记                  ← browser-manager + chrome.tsx
3  做 server 的两个工具（list_tabs / read_tab），只读      ← 本次 spike 的 TOOLS 直接搬
4  用真实的 Claude Code 配一次，验证"它真能读到标签文字"    ← 这就是第 3 层证据
5  写操作 + 按 origin 授权 + 审计                          ← 最后，且必须先有 1 的答案
```

**在这五步里，只有第 4 步能证明"接入成功"。** 1–3 全绿而第 4 步没做，状态只能写「已接线、未验证」。

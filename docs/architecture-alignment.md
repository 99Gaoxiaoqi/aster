# 架构对齐：Kaze 与 Aster（2026-11-20）

目的：不是"功能清单"，是**两边系统的形状**。每条给出"Kaze 怎么做 / 我们怎么做 / 差在哪 / 动它值不值"。
依据全部来自两边的源码（`D:\work\kaze-asar` 解包源码 与 `D:\work\aster`），不是印象。

## 一、进程与入口

| 项 | Kaze | Aster | 结论 |
|---|---|---|---|
| 主进程入口 | 2 个：`main/index.ts` + `agent/host.ts` | 2 个：`main/index.ts` + `agent/index.ts` | **已对齐** |
| agent 运行形态 | utilityProcess（独立入口，`externalizeDeps` 排除 pi） | utilityProcess（同形） | **已对齐** |
| 渲染进程 | 1 个 shell + 若干 `aster://` 页面 | 1 个 shell + 若干协议页面 | 同形，页面实现方式见第五节 |

## 二、preload 的切分（**真差异**）

```
Kaze  7 个 preload，按"被注入到哪种页面"切：
      shell · crx-shims（扩展兼容层）· webstore · translate · adblock · page-keys · page-identity
      原因：sandbox 的 preload 不能 require node_modules，必须整包打进每个 preload；
            而"页面里能拿到什么"是一个安全边界，不该由一个大对象里的分支决定

Aster 1 个 preload（111 个通道），页面侧的注入走 executeJavaScriptInIsolatedWorld
```

**判据**：**一个 preload 就是一条信任边界**。我们目前把"外壳能调什么"与"页面能拿什么"放在同一个对象里，
虽然页面拿不到它（页面根本没有 preload），但**边界是靠"没人给它挂 preload"成立的，不是靠结构成立的**。
⇒ 值得做，优先级中：把页面侧能力（page-identity / page-keys / translate / adblock）拆成独立入口。

## 三、IPC 契约（**真差异**）

```
Kaze  src/shared/ipc.ts 1135 行 = 唯一的契约文件；src/main/ipc.ts 108 行 = 注册
      渲染层从契约里取类型，通道名与参数形状只有一处

Aster  通道名散在 preload/index.ts（111 处）、renderer/bridge.ts（手写形状）、main/index.ts（handler）
      ⇒ 同一个通道有三处描述，且**今晚已经因此错过两次**：
        `search.suggest` vs `suggest.query`、`PublicSettings` 手写 vs 真实
```

**判据**：**形状必须从真实定义处抄**。现在没有"真实定义处"，只有三份手抄。
⇒ 值得做，优先级**高**：建 `src/shared/ipc.ts` 作为唯一契约，preload 与 bridge 从它导出。

## 四、持久化与校验（**真差异**）

```
Kaze  JsonStore：typebox schema + 载入时丢未知键 + 非法值回落默认 + 原子写 + 防抖（默认 300ms）
      好处：老版本留下的键不会静默跟着跑；文件损坏有明确回落

Aster  store-file.ts + 各 store 自己解析；没有 schema，没有"未知键"概念
```

**判据**：**一个读取器对不认识的字段静默保留，等于把上个版本的假设带进这个版本**。
⇒ 值得做，优先级中：先给 settings 与 spaces/pins 两个文件加 schema。

## 五、页面（`aster://` 等内部页）

```
Kaze  React 视图（newtab/history/bookmarks/downloads/skills/scheduled/signins…），与外壳共用组件与词表
Aster 主进程拼 HTML 字符串（history / bookmarks / activity / downloads / 错误页）
      ⇒ 静态、词表另取、改一次要动主进程字符串
```

**判据**：页面是"看得最多的一屏"，字符串拼出来的页面**没法用组件与词表**，也就是没法跟外壳一起演进。
⇒ 已在做（K1 选了 A 方案：第二个渲染入口 + **数据注入**，因为那个 view 是 sandbox 且没有 preload）。

## 六、渲染层状态

```
Kaze  15 个按域切分的 store（activity/agent/bookmarks/downloads/permissions/proxy/scheduled/settings/
      shell/signins/skills/translate/update/synced/external-agents）
Aster 一个 shell store + 组件内状态
```
⇒ **不照抄**：我们是先有闸（design-tokens / 布局数 / 遮罩）才长出来的结构，拆成 15 个 store 不会自动变好。
**要学的是"按域切"这条原则，不是那张清单**。

## 七、设计系统

```
Kaze  Tailwind v4 + 令牌；布局数在 src/shared/layout.ts（GAP 6 / PANEL_RADIUS 10 / TOOLBAR 40）
Aster CSS 自定义属性 + 四道闸（颜色字面量 / 字号与圆角阶梯 / 间距阶梯 / 重复属性登记）
      布局数已对齐 Kaze（gap 6 / radius 10 / 工具栏 46 与 40）
```
⇒ **我们的闸比它硬**（它靠约定，我们靠断言）。**不换 Tailwind**。

## 八、要做的四件（按价值排）

```
A1  IPC 契约文件        src/shared/ipc.ts 唯一形状；preload 与 bridge 从它导出          （高）
A2  preload 按边界拆    页面侧能力各自成入口，外壳不再是一个 111 通道的大对象            （中）
A3  持久化 schema       先 settings 与 spaces/pins：丢未知键 + 非法值回落 + 明确日志     （中）
A4  内部页 React 化     从 K1 新标签页开始，数据注入而不是 IPC 拉取                      （进行中）
```

## 九、明确不做

```
扩展支持 / 自动更新 / 换 Tailwind / 照搬 15 个 store —— 理由各自写在 docs/kaze-gaps-2026-11-18.md 与本文第六、七节
```
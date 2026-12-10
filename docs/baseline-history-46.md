## 历史页 token 清理（#46）：改前 computed 基线

> 量于 `main 61135ac` 的自建产物（bundle `index-C05fcsmp.js`），隔离 profile，真实历史 2 条。
> `src/main/index.ts` 在 `182d4d4` 上未变（`git diff 61135ac 182d4d4 -- src/main/index.ts` 为空），故本表适用。
> 改后只需**一次**窗口读数与下表逐项 diff：期望差异只有"圆角那一组"，其余逐字相同。

计数单位（别混）：
```
PAGE_TOKENS   去重后的 token 名 34 个（两种模式的声明合起来数）
              声明条数：浅色 33 / 深色 25
历史页 token块 声明条数：浅色 21 / 深色 17；历史页独有的**声明 0 个**、在用的 var 17 个全部在 PAGE_TOKENS 内
同名 token 取值：浅色、深色各 0 处差异
```

改前（浅色，默认模式）：

| 位置 | 计算值 |
|---|---|
| `:root` 的 `--radius-sm` / `--radius-md` / `--radius-lg` | `""` / `""` / `""`（未定义） |
| `.danger` / `.quiet` 圆角 · 高 | `0px` · `36px` |
| `.remove` 圆角 | `0px` |
| `.favicon` 圆角 | `0px` |
| `article` 圆角 | `8px`（模板字面量，不是 token） |
| `article` padding | `12px 16px` |
| `section` margin-top | `18px` |
| `.notice` margin-top | `10px` |
| `.confirm` | gap `10px` · padding `10px 12px` · 圆角 `8px` · 字号 `13px` |
| `.confirm a` | padding `2px 8px` · 圆角 `0px` · 字号 `12px` |
| `h1` | `32px` · margin-bottom `18px` |
| 搜索框 | 字号 `13px` · 高 `36px` |

改后期望（且只有这些）：
```
.danger/.quiet/.remove  圆角 0px → 8px
.favicon                圆角 0px → 4px（若走 --radius-sm）或 8px（若走 --radius-md，以规则为准）
--radius-*              由空变有值（4/8/12）
其余全部逐字相同
```

复算方式：`node scratch/probe-r3-history.mjs <tree>`（开两个本地 http 页 → 开 `aster://history` → 可选点一次删除链接到确认条 → 打印上表所有项）。

## 补：深色的同一张表（2026-12-10 加，S1 的"深色逐字不变"要靠它才有坐标）

同一夹具（本地两页 → `aster://history` → 点一次删除链接打开确认条），**同一次起窗**里用 `prefers-color-scheme` 模拟深色，
不另起窗、不换 profile。量于 `main 61135ac` 的自建产物（`out/main/index.js` md5 `c6c51f9c…`）。

| 位置 | 深色计算值（改前） |
|---|---|
| `:root` 的 `--radius-sm` / `--radius-md` / `--radius-lg` | `4px` / `8px` / `12px`（**只在 `@media dark` 里定义**，所以深色本来就有） |
| `--font-scale` | 未定义（`getPropertyValue` 回 `""`）——历史页此时还没有借到 `PAGE_TOKENS` |
| `.danger` / `.quiet` / `.remove` 圆角 | `8px` / `8px` / `8px` |
| `.favicon` 圆角 | `4px` |
| `.confirm a` 圆角 | `8px`（⇒ S1 之后它在**浅色**才出现 0→8，深色一直是对的） |
| `article` 圆角 · padding | `8px` · `12px 16px` |
| `section` margin-top · `.notice` margin-top | `18px` · `10px` |
| `h1` | `32px` · margin-bottom `18px` |
| `form.search` | 圆角 `8px` · 高 `36px` · 输入字号 `13px` |
| `.confirm` | 圆角 `8px` · gap `10px` · padding `10px 12px` · 字号 `13px` |
| `.confirm a` | padding `2px 8px` · 字号 `12px` |
| `.empty`（空态：搜索无命中才有这个 div） | 圆角 `12px` |
| `body` 字号 | `16px` |

改后判据：**上表 26 项在深色下逐字相同**，唯一允许的差异是 `--font-scale` 由 `""` 变 `1`
（变的是"定义有没有"，不是"字号变没变"——h1/输入/确认条/正文的值都在表里盯着）。

复算方式：`node scratch/probe-r46-s1.mjs <tree> [pagePort] [cdpPort]`，输出五个相位
（`lightRecords` / `lightConfirm` / `darkRecords` / `darkConfirm` / `lightEmpty`），逐相位 diff 两张表即可。

一处必须写明的现状（S1 之后仍在）：`.confirm` **外框**圆角是字面量 `8px`，`.confirm a` **链接**已改用 `var(--radius-md)`。
浅色下现在两者同值不同源；将来 `--radius-md` 若改，这个框会出现"外框不动、内链跟着动"。它与 `form.search` 的 `8px` 同批，
留给"半径全部 token 化"那一笔，不在 S1 里改。

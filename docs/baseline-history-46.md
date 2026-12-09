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

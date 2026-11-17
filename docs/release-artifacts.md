# 发布产物：哪些包存在、它们是不是它们说的那个版本

写这份是因为"删旧包"这个动作会用到它，而**清单错一个就会做错一个动作**。所有数字都能用一行命令复算，没有人工判断。

## 四个方向（每个方向回答不同的问题）

```
① 有包无 tag      0        包是凭空来的吗
② 有 tag 无包     60 / 3   包是丢了吗（60 = 全历史；3 = 版本 ≥ 最老幸存安装包）
③ 名字 ≠ 内容     10/10    文件名说的版本，是不是包里那版的版本
④ 内容 ≠ 该 tag   1 个点   包里的代码，是不是那个 tag 的代码（按可区分产物计数）
```

**②的两行不是矛盾，是两个范围**：

```
全历史  70 个 tag · 10 个包 · 缺包 60
        其中 32 个是 owner 批准的清理（0.4.2 → 0.26.2 已删），其余是打了 tag 没出包的版本
清理点  版本 ≥ release\ 里最老那个安装包的版本（当前 0.27.2）· 缺包 3 —— 这三个才是"要不要补打"的问题
```

只报 60 会让接手的人以为丢了 60 个包；只报 3 会让他以为全历史只缺 3 个。

## 现有 10 个包

```
0.27.2  0.27.3  0.29.0  0.30.0  0.31.0  0.32.0  0.32.1  0.32.2  0.32.3  0.32.4
缺 0.28.1 / 0.28.2（没有 0.28.0）：两版都有**产品改动**（新增 src/main/input-probe.ts 50 行 + browser-manager 接线），
打成 tag 但没出包 —— 属于"打了 tag 没打包"，不是"只改测试"
```

## ④ 怎么跑

```
node scripts/check-artifact.mjs <app.asar> <期望版本> [<必须存在的串> <必须不存在的串> | --hash <本机构建产物>]
```

`app.asar` 不在安装包里，在 NSIS 的 `$PLUGINSDIR\app-64.7z` 里：

```
7z x "release\Aster Setup 0.33.1.exe" -o%TEMP%\artcheck -y
7z x "%TEMP%\artcheck\$PLUGINSDIR\app-64.7z" -o%TEMP%\artcheck\app -y
⇒ %TEMP%\artcheck\app\resources\app.asar
```

（PowerShell 里 `$PLUGINSDIR` 会被当成空变量，用 `Join-Path` 拼字面量，别写双引号字符串。）

**两种模式强弱不同**：

```
--hash <file>     字节相等。强，前提是构建产物还在
两个探针串        只证明那几个字符在。弱：标记可能被 tree-shake 掉、改名、内联
                  ⇒ 实测过：拿模块名 input-probe 当探针假红（esbuild 内联后模块路径没了，函数名 holdsInput 在）
                  ⇒ 假红会把下一个人送到一个正确的包上去查
```

**阴性对照跑过**（都叫得对）：版本写错 ⇒ `FAIL version`；探针换一定不存在的串 ⇒ `FAIL present string`。

## ④ 整条链（已走通一次，`v0.33.1`）

```
tag v0.33.1 = 3884e19
  → dist:win 构建出 out\main\index.js       e5c7beb54d89664f…
  → record-build 写下 0.33.1.build.json     { oid: 3884e19, outMainSha256: e5c7beb…, tags: [v0.33.1] }
  → 从安装包解出 app.asar，算归档内 out\main\index.js
  ⇒ 与本机 out 哈希逐字节相同（283,827 bytes）· check-artifact --hash exit=0 · 已安装 0.33.1
```

**这条链的边界（不许越界读）**：

```
哈希能证明   安装包里的 bundle == 这台机器上那次构建的产物
哈希不能证明 那次构建的产物 == 那个 tag 的源码
⇒ 中间那环只有 build.json 的记录（oid + tag + dirty），它是记录不是证明
```

## 可重复性：实测一次（`v0.33.1`）

```
git worktree add ../aster-tag v0.33.1        # 干净工作树，不在主树上
electron-vite build                           # 从 tag 的源码构建
out\main\index.js  sha256 = e5c7beb54d89664f… # 与主树的构建产物逐字节相同
```

⇒ **"tag 的源码产出这份 bundle" 从自述变成了哈希相等**（这台机器、这套依赖下）。

**依赖也是重装过的，不是 junction**（第二次实验，`v0.33.5`）：

```
git worktree add ../aster-ci v0.33.5
npm ci                                        # 从 package-lock 重装，348 个包
npm run build → out\main\index.js = e5c7beb5… # 仍然相同
```

⇒ **"依赖相同"从构造出来的变成验出来的**（声明 + 安装两侧都是哈希）。

**分母要写出来**，否则"一致"和"看起来没问题"是同义词：

```
442/442 integrity 一致（lockfile 声明 492，缺 50 个均为 platform-optional）
⇒ "一致"覆盖的是 442，不是全部；那 50 个不在，是因为它们是别的平台的
```

**"可重复"要读准，否则下次会误判**：

```
正确的   同一工具链下，哈希与时间、工作树无关（4 次：3 次 junction + 1 次重装）
不是     "哈希永远不变" —— 改了源码哈希就该变，那是它该做的事
不是     工具链变化后仍然相同（未验，且不该假设）
不是     跨机器可重复（未验）
输入变化的正确性由另一条负责："包内容 == 构建产物"，不是这一条
```

两条仍不能越界：

```
跨机器不成立：换个 Node/Electron/编译器版本，同一个源不会给同样的字节
工具链变化未验，且不该假设
```

## 计数口径：按「可区分的产物」算

`0.32.4` 与 `0.33.1` 的包内 bundle **是同一份字节**（`e5c7beb5…`），因为 0.32.4 → 0.33.1 之间的 21 个 tag 只改了 `tests/` `scripts/` `docs/`——**这些不进包**。

⇒ ④ 报 **1 个点**，不是 2 个。**把同一份字节算两次，等于用同一个证据给两个结论作证**；而且哈希相等只证明"是同一份东西"，它没有能力证明"来自哪一个"。

## 写记录的守卫

`scripts/record-build.mjs` 的第一版给 0.32.8 写了一条记录，而它哈希的是 48 分钟前的 0.32.4 构建——**没有人构建过 0.32.8，只改了版本号**。一份描述"没有发生过的事"的 provenance，比没有文件更坏，因为下一个人会引用它。

两条守卫（都实测拒过）：

```
主（内容）  release\win-unpacked\…\app.asar 的版本 ≠ 要记的版本 ⇒ 拒
            refusing to record 0.33.0: the packaged build is 0.32.4
副（时间）  没有 unpacked 构建时，out\main\index.js 必须新于 30 分钟 ⇒ 拒
            refusing to record 0.33.0: the bundle is 51 minutes old
```

**记录只能在它描述的事情刚发生之后写**——和"不许在红树上打 tag"是同一条。

## 回退点

```
0.27.3  当时安装的版本
0.27.2  它的上一版
其余都是"可重建"（源码在 tag 里，npm run dist:win 一条命令）
```

**一个安装包的价值 = 它是不是某个被承诺过的回退点。**

## 一条 tag 的特殊状态

`v0.32.2` 是**红树 tag**。它现在**只在本地**（`git remote` 为空），保留它是因为它是"字节新鲜但套件红"这个状态的唯一实证。

```
一旦接上远端：先 git show v0.32.2 复核，不要默认推送
```

## 复算命令

```
git tag | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | wc -l     # tag 数
ls release/*Setup*.exe | wc -l                             # 包数
node scripts/tag-freshness.mjs --green                      # 当前 HEAD：字节新鲜 + 套件通过
```

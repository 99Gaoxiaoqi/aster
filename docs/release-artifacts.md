# 发布产物：哪些包存在、它们是不是它们说的那个版本

写这份是因为"删旧包"这个动作会用到它，而**清单错一个就会做错一个动作**。所有数字都能用一行命令复算，没有人工判断。

## 四个方向（每个方向回答不同的问题）

```
① 有包无 tag      0      包是凭空来的吗
② 有 tag 无包     60 / 3 包是丢了吗（60 = 全历史；3 = 版本 ≥ 最老幸存安装包）
③ 名字 ≠ 内容     10/10  文件名说的版本，是不是包里那版的版本
④ 内容 ≠ 该 tag   1 个点  包里的代码，是不是那个 tag 的代码（详见下文，按可区分产物计数）
```

## ④ 整条链（已走通一次，`v0.33.1`）

```
tag v0.33.1 = 3884e19
  → dist:win 构建出 out\main\index.js	e5c7beb54d89664f…
  → record-build 写下 release\0.33.1.build.json	{ oid: 3884e19, outMainSha256: e5c7beb… }
  → 从安装包里解出 app.asar，算归档内 out\main\index.js 的 sha256
  ⇒ 与本机 out 哈希逐字节相同 ⇒ 包里就是这次构建的产物，而记录说这次构建来自 3884e19
```

**这条链的边界（不许越界读）**：
```
哈希能证明   安装包里的 bundle == 这台机器上那次构建的产物
哈希不能证明 那次构建的产物 == 那个 tag 的源码
⇒ 中间那环只有 build.json 的记录（oid + tag + dirty），它是记录不是证明
⇒ 构建可重复性没验：同一棵树构建两次是否字节相同，跨机器比哈希更不成立
```

## 可重复性：实测一次（`v0.33.1`）

```
git worktree add ../aster-tag v0.33.1        # 干净工作树，不在主树上
electron-vite build                           # 从 tag 的源码构建
out\main\index.js  sha256 = e5c7beb54d89664f… # 与主树的构建产物逐字节相同
```

⇒ **"tag 的源码产出这份 bundle" 从自述变成了哈希相等**（这台机器、这套依赖下）。

两条仍不能越界：
```
依赖是 junction 过去的，不是从 package-lock.json 重装的 ⇒ "依赖相同"是构造出来的，不是验出来的
跨机器不成立：换个 Node/Electron/编译器版本，同一个源不会给同样的字节
```

## 计数口径：按「可区分的产物」算

`0.32.4` 与 `0.33.1` 的包内 bundle **是同一份字节**（`e5c7beb5…`），因为 0.32.4 → 0.33.1 之间的 21 个 tag 只改了 `tests/` `scripts/` `docs/`——**这些不进包**。

⇒ ④ 报 **1 个点**，不是 2 个。**把同一份字节算两次，等于用同一个证据给两个结论作证**；而且哈希相等只证明"是同一份东西"，它没有能力证明"来自哪一个"。


**写记录的守卫**（第一版没有，于是写出了一条假记录）：`release\win-unpacked\…\app.asar` 的版本必须等于要记的版本；没有 win-unpacked 时，`out\main\index.js` 必须新于 30 分钟。两条都实测拒过：
```
refusing to record 0.33.0: the packaged build is 0.32.4
refusing to record 0.33.0: the bundle is 51 minutes old
```


## ④ 怎么跑

```
node scripts/check-artifact.mjs <app.asar> <期望版本> <必须存在的串> <必须不存在的串>
```

`app.asar` 不在安装包里，在 NSIS 的 `$PLUGINSDIR\app-64.7z` 里：

```
7z x "release\Aster Setup 0.32.4.exe" -o%TEMP%\artcheck -y
7z x "%TEMP%\artcheck\$PLUGINSDIR\app-64.7z" -o%TEMP%\artcheck\app -y
⇒ %TEMP%\artcheck\app\resources\app.asar
```

（PowerShell 里 `$PLUGINSDIR` 会被当成空变量，用 `Join-Path` 拼字面量，别写双引号字符串。）

**探针必须是打包器保留的符号，不能是文件名。** 实测：拿 `input-probe`（模块名）当探针跑 `0.32.4`，`present string` 假红——esbuild 内联模块后**模块路径不存在了**，函数名 `holdsInput` 在。**一个假红会让人去查包，而包是好的。**

**阴性对照跑过**（两个都叫得对）：版本写错 ⇒ `FAIL version`；探针换成一个一定不存在的串 ⇒ `FAIL present string`。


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

## 回退点

```
0.27.3  当时安装的版本
0.27.2  它的上一版
其余都是"可重建"（源码在 tag 里，npm run dist:win 一条命令）
```

**一个安装包的价值 = 它是不是某个被承诺过的回退点。** 不是回退点的全可重建；是回退点的，删了就等于把"出问题就装回上一版"变成一句空话。

## 一条 tag 的特殊状态

`v0.32.2` 是**红树 tag**（工作树有未提交改动时打的）。它现在**只在本地**（`git remote` 为空），保留它是因为它是"字节新鲜但套件红"这个状态的唯一实证——`tag-freshness --green` 能叫出这个状态，正是因为它存在过。

```
一旦接上远端：先 git show v0.32.2 复核，不要默认推送
```

## 复算命令

```
git tag | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | wc -l     # tag 数
ls release/*Setup*.exe | wc -l                             # 包数
node scripts/tag-freshness.mjs --green                      # 当前 HEAD：字节新鲜 + 套件通过
```

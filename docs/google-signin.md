# Google 登录：三次尝试与真正的结论

2026-11-18 通过（`v0.35.2`）。这份文件记的是**为什么它花了三次**，因为下一次遇到"某站点拒绝这个浏览器"时，这个顺序会重演。

## 三次

```
v0.26.1   被拒
  量到  sec-ch-ua 系列头完全缺失；navigator.userAgentData.brands = [Not:A-Brand, Chromium]，没有 Google Chrome
  修    clientHintHeaders() + 给 brandList 补 Google Chrome + 用 UAData.prototype 的 getter 打补丁
  结论  修了，但**没有在真窗口按过** —— 这属于证据缺口，不是修复

v0.26.2 → v0.34.4   仍被拒（三次真按）
  量到  （用 scripts/probe-fingerprint.mjs，同一个窗口同时读"服务器看到的"和"页面读到的"）
        头      "Chromium";v="156", "Google Chrome";v="156", "Not:A-Brand";v="99"
        页面     [{Not:A-Brand,8},{Chromium,156}]                    没有 Google Chrome
        高熵     getHighEntropyValues 从未被接管，fullVersionList 里也没有 Google Chrome
        语言     navigator.languages = ["zh-CN","zh-Hans-CN"]，而头是 zh-CN,zh;q=0.9,en;q=0.8
  修    单一来源 brandEntries() + 接管 getHighEntropyValues + identitySource(languages) 同源派生
  结论  三个面**逐字一致**之后仍然被拒 ⇒ **"值一样"不是判据**

v0.35.2   通过
  换成 jackwener/electron 的构建（身份在 C++ 里生成），应用侧指纹代码在原生引擎上主动让路
```

## 真正的结论

**这些值不是"设对了就好"，而是必须由引擎自己产生。**

应用层 `setUserAgent()` 会丢掉 Chromium 的 client hints —— 那正是我们在 JS 里一遍遍补回来的东西。于是无论怎么对齐，浏览器都在**模仿自己**：值对得上，来源对不上。判据不在值里。

同一个引擎、同一个账号、同一台机器，Kaze 能过而我们不过，这一点是最强的证据：**差别不在我们写了什么，而在我们跑在什么上面。**

## 以后什么时候要重验

```
换回标准 Electron                     这条立刻失效
那个 fork 停更 / 我们升 Electron 大版本  要重跑 scripts/probe-native.mjs 对比
改了任何身份代码（browser-identity.ts）  scripts/probe-fingerprint.mjs 两边各跑一次
```

判据是 `%APPDATA%\aster\runtime.json` 里的 `vendor`：`kaze:1` 才代表这条结论仍然成立。

## 换运行时的代价（已接受，记在这里）

```
二进制 45.3.0，比 npm 的 45.3.2 旧一个补丁号；Chromium 156.0.8078.96
只有 darwin-arm64 / darwin-x64 / win32-x64 三种包，**没有 linux**
跟着作者的发版节奏走；他的改动我们只能读，不能定
process.versions.kaze 会把本应用标成"跑在 Kaze 的 Electron 上"（owner 已批准）
取包由 scripts/fetch-runtime.mjs 钉住 release + SHA256，校验不过就拒装
```
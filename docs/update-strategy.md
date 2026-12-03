# 更新策略：现在是什么、接通前要决定什么

这份文档只描述**现状与骨架**。仓库里没有 `electron-updater`，没有发布 token，也没有更新服务器；
`electron-builder.yml` 里的 `publish` 只是让构建产出 `app-update.yml`，不会上传任何东西。

## 1. 现状（不要把它读成自动更新）

| 事实 | 位置 |
| --- | --- |
| 更新检查是**手动**的：设置页一个按钮，读一个 feed，比较版本，给出下载链接 | `src/main/update.ts`、`aster:update:check`、`src/renderer/src/update-settings.tsx` |
| 默认 feed 是 GitHub Releases API | `https://api.github.com/repos/99Gaoxiaoqi/aster/releases/latest` |
| 安装包不带代码签名 | `electron-builder.yml` 的 `win.signExecutable: false` |
| 检查通过后**不下载、不安装**；下载是人的动作 | `update-settings.tsx` 的文案与实现 |

这不是临时欠账：`src/main/update.ts` 的注释写明了取舍——"一个没法端到端验证的 updater，发布出去只是
一个承诺"。要改成自动更新，先把下面第 6 节的代码接上，再谈发布。

## 2. 发布渠道：GitHub Releases + generic 提供者

`electron-builder.yml` 的骨架：

```yaml
publish:
  provider: generic
  url: https://github.com/99Gaoxiaoqi/aster/releases/latest/download
```

选 `generic` 而不是 `github` 提供者的原因：

```
generic   electron-updater 直接按 url + 文件名取 latest.yml 和安装包，不调 GitHub API
github    走 Releases API，公共仓库可用，但会吃 API 限额，私有时必须带 token
```

当前仓库是公共的，两个都能用；`generic` 少一层 API 依赖，且 feed 地址就是浏览器能打开的下载地址，
排障时可以直接用 `curl` 验证。

发布时 GitHub Release 需要带上两个资产（`npm run dist:win` 产出）：

```
latest.yml                      electron-builder 生成的版本清单（含 sha512、path、releaseDate）
Aster Setup 0.43.5.exe          nsis 安装包，文件名必须与 latest.yml 里的 path 完全一致
```

`latest.yml` 的 `sha512` 是更新完整性的唯一凭据（见第 4 节）。手动上传时漏掉它或改名，更新就会 404
或校验失败。

**已知的小坑**：默认产物名带空格（`Aster Setup …exe`）。generic 提供者用 URL 拼接文件名，空格会被
编码成 `%20`，GitHub 能处理，但自建 CDN 或某些代理不一定。如果以后换 CDN，先把产物名改成
`Aster-${version}-setup.${ext}` 再上传；改名前要同步改 `docs/release-artifacts.md` 里的解包命令。

## 3. `app-update.yml` 在什么条件下出现

electron-builder 只在下面两个条件同时成立时，把 `app-update.yml` 写进 `resources/`：

```
1. 配置了 publish（任何 provider，包括上面的 generic）
2. 打包的是 nsis（或 nsis-*）目标，不只是 --dir
```

判据在 `app-builder-lib/out/publish/PublishManager.js` 的 `isSuitableWindowsTarget`：`--dir` 产出的
target 名是 `dir`，不在名单里，所以 **`npm run dist`（unpacked）不会生成它**。要验证必须跑
`npm run dist:win`，再检查 `release/win-unpacked/resources/app-update.yml`——**看到文件只说明配置生效，
不说明更新可用**。

同一次 nsis 构建还会在 `release/` 写 `latest.yml`；它是 electron-updater 的版本清单，不是 GitHub
Release 自动生成的。

## 4. 无签名证书的现状

`signExecutable: false` 跳过的是**代码签名**，不是资源编辑：图标和版本元数据仍由 rcedit 写进
`Aster.exe`（见 `win.icon` 与 README 的图标一节）。

没有证书意味着：

| 影响 | 具体表现 |
| --- | --- |
| SmartScreen | 首次运行显示"Windows 已保护你的电脑 / 未知发布者"，用户必须点"更多信息 → 仍要运行" |
| 发布者名 | 文件属性里没有公司/个人签名主体，安装包和 exe 都是"未知" |
| 更新包签名校验 | `electron-updater` 的 Windows 签名校验（`verifyUpdateCodeSignature`）不可用，只能依赖 `latest.yml` 的 sha512 + HTTPS |
| 声誉累积 | SmartScreen 的声誉与证书主体绑定；换证书等于重新开始累积 |

sha512 能证明"下载到的字节与发布清单一致"，**不能证明发布清单本身来自 Aster 作者**——它依赖 GitHub
账号与 TLS。这是无签名自动更新的边界，也是第 6 节第一个决策的原因。

## 5. 接通自动更新时改什么（本次不写代码）

最小接线，按顺序：

```ts
// 依赖：npm i electron-updater（会新增 app-update.yml 的读取方）
import { autoUpdater } from 'electron-updater'

autoUpdater.autoDownload = false        // 与现有"下载是人的决定"保持一致
autoUpdater.on('update-available', ...) // 渲染层提示，不自动装
autoUpdater.on('error', ...)            // 离线是常态，不当成崩溃
// 用户点"下载"后：await autoUpdater.downloadUpdate(); 再 quitAndInstall()
```

同时要决定：检查频率、是否允许后台下载、失败重试上限、更新日志展示位置。现有
`aster:update:check` 可以保留作为"只检查不下载"的轻量路径，或整体替换为 `autoUpdater.checkForUpdates()`；
两者不要同时存在，否则设置页会出现两个"检查更新"。

## 6. 需要 owner 决策的点

1. **要不要买代码签名证书** —— **已决策（2026-12-03）：不买。** 维持 `signExecutable: false` 现状。
   - 后果（接受）：安装包与 exe 长期显示"未知发布者"，SmartScreen 警告在声誉累积前持续出现，安装时需点"仍要运行"。
   - 自动更新的完整性只剩 sha512 + HTTPS，没有来源认证；`latest.yml` 必须始终通过 HTTPS 分发，防篡改靠分发渠道。
   - 将来若要补签名：OV 证书消除"未知发布者"（SmartScreen 声誉需时间累积）；EV 证书配硬件 token / 云 HSM，声誉建立更快、流水线更复杂。第 5 节的接线不受此决策影响。
2. **自动更新开关**：默认关闭（与现状一致）还是默认开启；关闭时是否仍后台检查。
3. **发布通道**：只用 `latest`，还是加 `beta`（electron-builder 的 channel 与 `latest.yml`/`beta.yml` 命名）。
4. **产物命名**：是否改成无空格（影响 `latest.yml`、release 资产名、`docs/release-artifacts.md`）。
5. **发布权限**：谁持有 GitHub token、token 放在哪（CI secret vs 本地），是否需要 `--publish never` 的强制人工上传流程。

## 7. 验证清单（配置变更后）

```powershell
npm run dist:win                               # 产出 release\win-unpacked 与 NSIS 安装包
Get-Content release\win-unpacked\resources\app-update.yml   # provider / url 是否为预期
Get-Content release\latest.yml                              # version / path / sha512
# 发布后（不要在没有 latest.yml 的 release 上测）：
curl -I https://github.com/99Gaoxiaoqi/aster/releases/latest/download/latest.yml
```

图标与签名是两件事：`win-unpacked\Aster.exe` 有 Aster 图标，但文件属性里仍然没有签名——这是当前
`signExecutable: false` 的预期结果，不是构建失败。

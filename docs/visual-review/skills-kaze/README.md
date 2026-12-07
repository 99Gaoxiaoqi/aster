# Skills pane: Kaze 0.43 对齐

同一份种子数据（一个手写技能、一个站点技能、`.site-learning.json` 里 3 次教学、两条重复提问的聊天记录），
真实窗口 1440×920，CDP `Page.captureScreenshot`：

| 文件 | 树 | 时间 |
|---|---|---|
| `before.png` | HEAD `b92dc7a`（独立 worktree 构建） | 2026-12-08 |
| `after.png` | 本分支，`b92dc7a` + 本批改动 | 2026-12-08 |

复现：

```sh
npx electron-vite build
ASTER_USER_DATA=<种子目录> ./node_modules/.bin/electron . --remote-debugging-port=9333
node scripts/skills-shot.mjs --out docs/visual-review/skills-kaze --prefix after --port 9333
```

`before.png` 只有“我的技能/市场”两页与列表；`after.png` 多了三块：

- **为你准备的技能**：每条offer 显示次数与用户原话，带“试一下 / 存为技能 / 不用”和“不定时 / 每天 / 每个工作日”选择。
- **agent 对网站的了解**：`对 github.com 的了解：在那里学到的东西`＋`来自 3 次任务 · 日期`。
- **新建技能 / 打开技能文件夹**两个按钮。

视觉限制：本次会话没有可用的图像模型，截图以尺寸与 DOM 文本核对（offers、read lessons、schedule 选择器均在
`after` 的 `.skills-made` / `.skills-lessons` 里），未做逐像素目检。

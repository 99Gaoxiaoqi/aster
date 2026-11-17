import { readFileSync, writeFileSync } from 'node:fs'

// Append section G to the layer-3 backlog, keeping the file's own LF endings.
const file = 'docs/verification-backlog.md'
const anchor = '## 记录规则'

const section = `## G. 会话分层（迁移做错会把已登录站点全部踢下线）

\`\`\`
先决条件：设置项 sessionLayout = 'split'，并且已经发生过一次迁移
按  升级后**第一次启动、什么页面都还没打开**的时候
看  之前登录着的站点（挑 2–3 个）重开后**仍然是登录状态**
没  全部退出登录          ⇒ 迁移没跑或跑失败；看设置页有没有"有 N 个站点需要重新登录"
    一部分退出、一部分在  ⇒ 这是**已知缺口**（cookie 迁了，localStorage 没迁），不是 bug，
                            但必须和"全部退出"区分开，后者才是 R1

按  打开一个隐私标签，登录任意站点，关掉整个应用，重新打开应用，再开一个隐私标签，访问那个站点
看  是**未登录**状态，且地址栏没有该站点的历史补全
没  仍然是登录的        ⇒ 隐私分区被写进磁盘了（persist: 泄漏）。**这是最严重的一条**，
                          因为它不会有任何别的东西报错

按  普通标签里登录站点 A，然后隐私标签打开站点 A
看  隐私标签里是未登录的
没  隐私标签里已登录    ⇒ 两个标签同一个 session，"分层"只是一次改名

按  在 split 布局下访问一个会申请摄像头/麦克风的页面
看  仍然弹系统询问（和分层前一样）
没  不询问就直接给了    ⇒ 权限 handler 没装到新分区。**这条只能靠"故意访问摄像头"验**，
                          没有别的信号；代码里 handlerGaps() 能提前查出来，但它查的是计划不是现实

按  设置里把 sessionLayout 改回 'shared'，重启
看  能用，并且之前 split 期间的登录态**看不见了**（数据没删，只是另一个分区）
没  崩溃              ⇒ 回退路径坏了，比迁移失败更严重
\`\`\`

**构造不出来的**：迁移中途失败的提示（需要一次真实的 cookie 复制失败）。所以"有 N 个站点无法迁移"这句话目前只有单元测试证明它会长成这样，**没有人在真窗口里见过它**。

`

const source = readFileSync(file, 'utf8')
if (source.includes('## G. 会话分层')) {
  console.error('already present, nothing appended')
  process.exit(1)
}
if (!source.includes(anchor)) {
  console.error('anchor not found, nothing appended')
  process.exit(1)
}
const next = source.replace(anchor, section + anchor)
if (next === source) {
  console.error('replace changed nothing')
  process.exit(1)
}
writeFileSync(file, next)
console.log('appended section G before the recording rules, bytes now ' + Buffer.byteLength(next, 'utf8'))

// The five keys the three label modules now ask for, in both catalogs.
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'src/renderer/src/messages.ts'
const original = readFileSync(FILE, 'utf8')

const zhAnchor = "  'menu.label': '上下文菜单',"
const enAnchor = "  'menu.label': 'Context menu',"
for (const anchor of [zhAnchor, enAnchor]) {
  if (!original.includes(anchor)) {
    console.error('anchor missing, nothing written: ' + JSON.stringify(anchor))
    process.exit(1)
  }
}

const zh = [
  "  'adblock.off': '广告拦截已关闭',",
  "  'adblock.unwired': '已开启（拦截尚未接入网络层，暂无统计）',",
  "  'adblock.blocked': '已拦截 {count} 个请求',",
  "  'palette.untitledTab': '未命名标签页',",
  "  'palette.visitCount': '{count} 次',"
].join('\n')

const en = [
  "  'adblock.off': 'Ad blocking is off',",
  "  'adblock.unwired': 'On, but blocking is not connected to the network layer yet, so there are no counts',",
  "  'adblock.blocked': 'Blocked {count} requests',",
  "  'palette.untitledTab': 'Untitled tab',",
  "  'palette.visitCount': '{count} visits',"
].join('\n')

const next = original.replace(zhAnchor, zh + '\n' + zhAnchor).replace(enAnchor, en + '\n' + enAnchor)
if (next === original) {
  console.error('no change')
  process.exit(1)
}
const added = (next.match(/'(adblock\.(off|unwired|blocked)|palette\.(untitledTab|visitCount))'/g) ?? []).length
if (added !== 10) {
  console.error('expected 10 new key lines (5 keys x 2), wrote ' + added + ' - refusing')
  process.exit(1)
}
writeFileSync(FILE, next)
console.log('  added 5 keys to both catalogs')

// Add the keys the five newly converted files ask for, in both catalogs.
// Anchored on each language's own last entry; every anchor verified before anything is written.
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'src/renderer/src/messages.ts'
const original = readFileSync(FILE, 'utf8')

const zhAnchor = "  'theme.dark': '深色'\n}"
const enAnchor = "  'theme.dark': 'Dark'\n}"
for (const anchor of [zhAnchor, enAnchor]) {
  if (!original.includes(anchor)) {
    console.error('anchor missing, nothing written: ' + JSON.stringify(anchor))
    process.exit(1)
  }
}

const zh = [
  "  'chrome.privateTabLabel': '隐私标签页',",
  "  'chrome.privateTabHint': '这一页用的是内存会话：不写历史、不写活动记录、不进会话恢复',",
  "  'chrome.mutedLabel': '已静音',",
  "  'chrome.mutedHint': '这个标签已静音',",
  "  'chrome.groupsUnavailable': '分组暂时不可用，已按平铺显示',",
  "  'palette.label': '命令面板',",
  "  'palette.placeholder': '输入命令或标签页标题，例如 新建、历史、接管',",
  "  'palette.empty': '没有匹配的命令或标签页',",
  "  'pins.label': '固定页面',",
  "  'pins.unpinLabel': '取消固定 {title}',",
  "  'pins.pinCurrent': '固定当前标签页',",
  "  'pins.refused': '无法固定此页',",
  "  'pins.pin': '固定此页',",
  "  'peek.placeholder': '预览中…',",
  "  'menu.label': '上下文菜单'"
].join('\n')

const en = [
  "  'chrome.privateTabLabel': 'Private tab',",
  "  'chrome.privateTabHint': 'This page uses an in-memory session: no history, no activity record, no session restore',",
  "  'chrome.mutedLabel': 'Muted',",
  "  'chrome.mutedHint': 'This tab is muted',",
  "  'chrome.groupsUnavailable': 'Grouping is unavailable right now, so tabs are shown flat',",
  "  'palette.label': 'Command palette',",
  "  'palette.placeholder': 'Type a command or a tab title, for example new, history, take over',",
  "  'palette.empty': 'No matching commands or tabs',",
  "  'pins.label': 'Pinned pages',",
  "  'pins.unpinLabel': 'Unpin {title}',",
  "  'pins.pinCurrent': 'Pin the current tab',",
  "  'pins.refused': 'This page cannot be pinned',",
  "  'pins.pin': 'Pin this page',",
  "  'peek.placeholder': 'Loading preview…',",
  "  'menu.label': 'Context menu'"
].join('\n')

const next = original
  .replace(zhAnchor, zh + "\n  'theme.dark': '深色'\n}")
  .replace(enAnchor, en + "\n  'theme.dark': 'Dark'\n}")

if (next === original) {
  console.error('no change')
  process.exit(1)
}
// 15 keys x 2 languages = 30 occurrences of these prefixes; a short count means a replace silently missed.
const added = (next.match(/'(chrome|palette|pins|peek|menu)\./g) ?? []).length
if (added !== 30) {
  console.error('expected 30 new key lines, wrote ' + added + ' - refusing')
  process.exit(1)
}
writeFileSync(FILE, next)
console.log('  added 15 keys to both catalogs')

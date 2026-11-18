// Finish clear-data: 21 keys into both catalogs, plus the two strings the first pass missed in the view.
//
// The catalogs gained keys after `theme.dark` while I was working, so that line now carries a comma and the
// closing-brace anchor no longer matches. The new keys are inserted immediately before it, and every inserted
// line ends with a comma - correct in both spellings, because the theme line keeps its own comma or closes the
// object without one.
import { readFileSync, writeFileSync } from 'node:fs'

const VIEW = 'src/renderer/src/clear-data-settings.tsx'
const CATALOG = 'src/renderer/src/messages.ts'

const viewOriginal = readFileSync(VIEW, 'utf8')
const viewPairs = [
  ["setError('读不到当前的数据量')", "setError(t('clear.readFailed'))"],
  [
    '{counts === null && error === null ? <p className="hint">读取中…</p> : null}',
    "{counts === null && error === null ? <p className=\"hint\">{t('clear.reading')}</p> : null}"
  ]
]
const viewMissing = viewPairs.filter(([from]) => !viewOriginal.includes(from)).map(([from]) => from.slice(0, 60))
if (viewMissing.length > 0) {
  console.error('view anchors missing, nothing written:\n  ' + viewMissing.join('\n  '))
  process.exit(1)
}

const catalogOriginal = readFileSync(CATALOG, 'utf8')
const zhLine = catalogOriginal.includes("  'theme.dark': '深色',\n") ? "  'theme.dark': '深色',\n" : "  'theme.dark': '深色'\n}"
const enLine = catalogOriginal.includes("  'theme.dark': 'Dark',\n") ? "  'theme.dark': 'Dark',\n" : "  'theme.dark': 'Dark'\n}"
if (!catalogOriginal.includes(zhLine) || !catalogOriginal.includes(enLine)) {
  console.error('catalog anchors missing, nothing written')
  process.exit(1)
}

const keys = [
  ['clear.title', '清除浏览数据', 'Clear browsing data'],
  ['clear.intro', '每一项单独选，因为它们的代价不一样：Cookie 会让你在每个网站退出登录。', 'Each kind is chosen separately because they cost different things: clearing cookies signs you out everywhere.'],
  ['clear.history.title', '浏览历史', 'Browsing history'],
  ['clear.history.cost', '地址栏就不会再提示你以前去过哪儿', 'The address bar will stop suggesting places you have been'],
  ['clear.activity.title', '活动记录', 'Activity record'],
  ['clear.activity.cost', 'agent 做过什么、下载过什么的那份记录会没', 'The log of what the agent did and what was downloaded is gone'],
  ['clear.cookies.title', 'Cookie 与站点数据', 'Cookies and site data'],
  ['clear.cookies.cost', '所有网站都会退出登录', 'Every site will sign you out'],
  ['clear.cache.title', '缓存文件', 'Cache files'],
  ['clear.cache.cost', '网页会稍微慢一次，别的没有影响', 'Pages will be slow once; nothing else changes'],
  ['clear.unit.items', '条', 'rows'],
  ['clear.unit.megabytes', 'MB', 'MB'],
  ['clear.rowCount', '：{count} {unit}', ': {count} {unit}'],
  ['clear.reading', '读取中…', 'Reading…'],
  ['clear.readFailed', '读不到当前的数据量', 'Could not read the current amounts'],
  ['clear.failed', '清除失败', 'Could not clear'],
  ['clear.nothingCleared', '什么都没清。', 'Nothing was cleared.'],
  ['clear.cleared', '已清除：{names}', 'Cleared: {names}'],
  ['clear.unknownKinds', '有不认识的选择：{names}（那几个没清）', 'Unrecognised choices: {names} (those were left alone)'],
  ['clear.confirmNamed', '确定清除：{names}', 'Clear: {names}'],
  ['clear.confirmButton', '清除选中的', 'Clear selected']
]

const quote = (value) => "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
const zhBlock = keys.map(([key, zh]) => `  ${quote(key)}: ${quote(zh)},`).join('\n') + '\n'
const enBlock = keys.map(([key, , en]) => `  ${quote(key)}: ${quote(en)},`).join('\n') + '\n'

const catalogNext = catalogOriginal.replace(zhLine, zhBlock + zhLine).replace(enLine, enBlock + enLine)
const added = (catalogNext.match(/^  'clear\./gm) ?? []).length
if (added !== keys.length * 2) {
  console.error(`expected ${keys.length * 2} clear.* lines, found ${added} - refusing`)
  process.exit(1)
}

let viewNext = viewOriginal
for (const [from, to] of viewPairs) viewNext = viewNext.split(from).join(to)
if (viewNext === viewOriginal) {
  console.error('view unchanged - refusing')
  process.exit(1)
}

writeFileSync(CATALOG, catalogNext)
writeFileSync(VIEW, viewNext)
console.log(`  added ${keys.length} keys to both catalogs and finished the view`)

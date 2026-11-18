// Move the clear-data copy out of the shared table, per Cindy's rule: kinds stay in shared, words go to the
// catalog and are looked up by kind. `summarize` stops deciding the language and takes a label function instead.
import { readFileSync, writeFileSync } from 'node:fs'

const SHARED = 'src/shared/clear-data.ts'
const original = readFileSync(SHARED, 'utf8')

const copyBlock =
  "export interface ClearLabels {\n  readonly title: string\n  /** What is lost, in the person's terms rather than the API's. */\n  readonly cost: string\n}\n\nexport const CLEAR_COPY: Record<ClearKind, ClearLabels> = {\n  history: { title: '浏览历史', cost: '地址栏就不会再提示你以前去过哪儿' },\n  activity: { title: '活动记录', cost: 'agent 做过什么、下载过什么的那份记录会没' },\n  cookies: { title: 'Cookie 与站点数据', cost: '所有网站都会退出登录' },\n  cache: { title: '缓存文件', cost: '网页会稍微慢一次，别的没有影响' }\n}\n\n"

const summarizeOld =
  "/** The sentence shown before anything is deleted, including \"nothing is selected\". */\nexport const summarize = (kinds: readonly ClearKind[], counts: ClearCounts): string => {\n  if (kinds.length === 0) return '什么都没选。'\n  const lines = kinds.map((kind) => {\n    const count = counts[kind] ?? 0\n    const unit = kind === 'cache' ? 'MB' : '条'\n    return `${CLEAR_COPY[kind].title}：${count} ${unit}`\n  })\n  return lines.join('；')\n}"

const summarizeNew =
  "/**\n * The sentence shown before anything is deleted, including \"nothing is selected\".\n *\n * It takes `label` and `empty` rather than holding the words itself: this file is shared with the main process,\n * which has no business knowing which language the person in front of the window reads. The caller supplies the\n * copy; the shape of the sentence stays here, where it is tested.\n */\nexport const summarize = (\n  kinds: readonly ClearKind[],\n  counts: ClearCounts,\n  label: (kind: ClearKind) => string,\n  empty: string\n): string => {\n  if (kinds.length === 0) return empty\n  const lines = kinds.map((kind) => {\n    const count = counts[kind] ?? 0\n    // Megabytes for the cache, rows for everything else: the unit is part of the sentence, so it is supplied.\n    return label(kind).replace('{count}', String(count))\n  })\n  return lines.join('; ')\n}"

for (const [from, what] of [
  [copyBlock, 'copy block'],
  [summarizeOld, 'summarize']
]) {
  if (!original.includes(from)) {
    console.error(`anchor missing (${what}), nothing written`)
    process.exit(1)
  }
}

let next = original.replace(copyBlock, '').replace(summarizeOld, summarizeNew)
if (next === original) {
  console.error('no change')
  process.exit(1)
}
if (next.includes('CLEAR_COPY')) {
  console.error('CLEAR_COPY survived the edit - refusing')
  process.exit(1)
}
// Code lines only: this module's comments are deliberately prose, and a guard that counted them would refuse
// a correct conversion (it did, on the first run, because of "0 条" in a doc comment).
const codeWithChinese = next
  .split(/\r?\n/)
  .filter((line) => {
    const trimmed = line.trim()
    return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))
  })
  .filter((line) => /[\u4e00-\u9fff]/.test(line))
if (codeWithChinese.length > 0) {
  console.error('Chinese remains on a code line - refusing to write a half-converted module:\n  ' + codeWithChinese.join('\n  '))
  process.exit(1)
}
writeFileSync(SHARED, next)
console.log('  shared/clear-data.ts: copy removed, summarize takes its words')

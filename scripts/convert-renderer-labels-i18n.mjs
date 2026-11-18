// Take the language out of three renderer modules: they take a `t` now, the way relative-time already does.
import { readFileSync, writeFileSync } from 'node:fs'

const edits = [
  {
    file: 'src/renderer/src/adblock-allowlist.ts',
    pairs: [
      [
        "export const blockCountLabel = (enabled: boolean, wireStatus: 'unwired' | 'wired', blocked: number): string => {\n  if (!enabled) return '广告拦截已关闭'\n  if (wireStatus === 'unwired') return '已开启（拦截尚未接入网络层，暂无统计）'\n  return '已拦截 ' + blocked + ' 个请求'\n}",
        "/**\n * The status line under the switch.\n *\n * It takes `t` rather than returning a sentence: this module has no business deciding which language the\n * reader uses, and a test that asserted the Chinese wording would pin the product to one locale. Same shape\n * as `describeAge(updatedAt, now, t)` in relative-time.\n */\nexport const blockCountLabel = (\n  enabled: boolean,\n  wireStatus: 'unwired' | 'wired',\n  blocked: number,\n  t: (key: string, params?: Record<string, string | number>) => string\n): string => {\n  if (!enabled) return t('adblock.off')\n  // \"On, but nothing measured yet\" is a different statement from \"on and blocking nothing\" - saying zero\n  // here would be a claim, not a reading.\n  if (wireStatus === 'unwired') return t('adblock.unwired')\n  return t('adblock.blocked', { count: blocked })\n}"
      ]
    ]
  },
  {
    file: 'src/renderer/src/palette-tabs.ts',
    pairs: [
      [
        'export const tabRowLabel = (tab: SearchableTab): { title: string; detail: string } => {\n  const title = tab.title.trim() === \'\' ? \'未命名标签页\' : tab.title.trim()',
        "export const tabRowLabel = (\n  tab: SearchableTab,\n  t: (key: string) => string\n): { title: string; detail: string } => {\n  const title = tab.title.trim() === '' ? t('palette.untitledTab') : tab.title.trim()"
      ]
    ]
  },
  {
    file: 'src/renderer/src/palette-history.ts',
    pairs: [
      [
        "    detail: visit.visitCount > 1 ? `${withoutScheme} · ${visit.visitCount} 次` : withoutScheme",
        "    detail:\n      visit.visitCount > 1\n        ? `${withoutScheme} · ${t('palette.visitCount', { count: visit.visitCount })}`\n        : withoutScheme"
      ]
    ]
  }
]

// Pass 1: anchors.
const problems = []
const originals = new Map()
for (const edit of edits) {
  const text = readFileSync(edit.file, 'utf8')
  originals.set(edit.file, text)
  for (const [from] of edit.pairs) {
    if (!text.includes(from)) problems.push(`${edit.file}: missing anchor -> ${from.slice(0, 60)}`)
  }
}
if (problems.length > 0) {
  console.error('nothing written:\n  ' + problems.join('\n  '))
  process.exit(1)
}

// Pass 2: write.
for (const edit of edits) {
  const text = originals.get(edit.file)
  let next = text
  for (const [from, to] of edit.pairs) next = next.split(from).join(to)
  if (next === text) {
    console.error(`${edit.file}: no change`)
    process.exit(1)
  }
  writeFileSync(edit.file, next)
  console.log('  converted ' + edit.file)
}

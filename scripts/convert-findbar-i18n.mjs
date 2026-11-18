// Convert find-bar.tsx to catalog keys.
import { readFileSync, writeFileSync } from 'node:fs'

const fail = (m) => {
  console.error(m)
  process.exit(1)
}
const edit = (file, pairs) => {
  const original = readFileSync(file, 'utf8')
  let next = original
  for (const [from, to] of pairs) {
    if (!next.includes(from)) fail(`${file}: anchor not found -> ${from.slice(0, 70)}`)
    next = next.split(from).join(to)
  }
  if (next === original) fail(`${file}: no change`)
  writeFileSync(file, next)
  console.log('  edited ' + file)
}

edit('src/renderer/src/find-bar.tsx', [
  ["import { useShell } from './store'", "import { useShell } from './store'\nimport { useTranslate } from './use-i18n'"],
  ['export function FindBar(): ReactElement | null {\n  const findOpen', "export function FindBar(): ReactElement | null {\n  const t = useTranslate()\n  const findOpen"],
  ['aria-label="在页面中查找"', "aria-label={t('find.label')}"],
  ['placeholder="在页面中查找"', "placeholder={t('find.placeholder')}"],
  ["if (status === 'not-wired') return '查找尚未接线'", "if (status === 'not-wired') return t('find.notWired')"],
  ["if (status === 'none') return '无结果'", "if (status === 'none') return t('find.none')"],
  ['aria-label="上一个"', "aria-label={t('find.previous')}"],
  ['aria-label="下一个"', "aria-label={t('find.next')}"],
  ['aria-label="关闭查找"', "aria-label={t('find.close')}"],
  ['        上一个', "        {t('find.previous')}"],
  ['        下一个', "        {t('find.next')}"],
  ['        关闭', "        {t('find.close')}"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'adblock.alreadyListed': '这个站点已经在列表里'",
    `  'adblock.alreadyListed': '这个站点已经在列表里',
  'find.label': '在页面中查找',
  'find.placeholder': '在页面中查找',
  'find.notWired': '查找尚未接线',
  'find.none': '无结果',
  'find.previous': '上一个',
  'find.next': '下一个',
  'find.close': '关闭'`
  ],
  [
    "  'adblock.alreadyListed': 'That site is already in the list'",
    `  'adblock.alreadyListed': 'That site is already in the list',
  'find.label': 'Find in page',
  'find.placeholder': 'Find in page',
  'find.notWired': 'Find is not wired yet',
  'find.none': 'No results',
  'find.previous': 'Previous',
  'find.next': 'Next',
  'find.close': 'Close'`
  ]
])
console.log('done')

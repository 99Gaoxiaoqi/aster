// Convert default-browser-settings.tsx to catalog keys.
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

edit('src/renderer/src/default-browser-settings.tsx', [
  ["import type { ReactElement } from 'react'", "import type { ReactElement } from 'react'\n\nimport { useTranslate } from './use-i18n'"],
  ['export function DefaultBrowserSettings(): ReactElement {', 'export function DefaultBrowserSettings(): ReactElement {\n  const t = useTranslate()'],
  ["setDetail('读取失败')", "setDetail(t('defaultBrowser.readFailed'))"],
  [
    "setDetail(result.opened ? '已打开系统的「默认应用」设置页，在那一页里选择 Aster。选完回到这里，状态会自己刷新。' : '这个平台打不开设置页。')",
    "setDetail(result.opened ? t('defaultBrowser.opened') : t('defaultBrowser.cannotOpen'))"
  ],
  ["setDetail('打不开设置页。')", "setDetail(t('defaultBrowser.cannotOpen'))"],
  ['<h3>默认浏览器</h3>', "<h3>{t('defaultBrowser.title')}</h3>"],
  ["? '正在读取…'", "? t('defaultBrowser.reading')"],
  ["? 'Aster 现在是默认浏览器。'", "? t('defaultBrowser.isDefault')"],
  ["? 'Aster 现在不是默认浏览器，点下面的按钮去系统设置里选它。'", "? t('defaultBrowser.notDefault')"],
  ["{busy ? '打开中…' : '打开系统设置'}", "{busy ? t('defaultBrowser.opening') : t('defaultBrowser.openSettings')}"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'find.close': '关闭'",
    `  'find.close': '关闭',
  'defaultBrowser.title': '默认浏览器',
  'defaultBrowser.reading': '正在读取…',
  'defaultBrowser.isDefault': 'Aster 现在是默认浏览器。',
  'defaultBrowser.notDefault': 'Aster 现在不是默认浏览器，点下面的按钮去系统设置里选它。',
  'defaultBrowser.unknown': '无法判断{detail}',
  'defaultBrowser.openSettings': '打开系统设置',
  'defaultBrowser.opening': '打开中…',
  'defaultBrowser.opened': '已打开系统的「默认应用」设置页，在那一页里选择 Aster。选完回到这里，状态会自己刷新。',
  'defaultBrowser.cannotOpen': '打不开设置页。',
  'defaultBrowser.readFailed': '读取失败'`
  ],
  [
    "  'find.close': 'Close'",
    `  'find.close': 'Close',
  'defaultBrowser.title': 'Default browser',
  'defaultBrowser.reading': 'Reading…',
  'defaultBrowser.isDefault': 'Aster is the default browser.',
  'defaultBrowser.notDefault': 'Aster is not the default browser. Use the button below to pick it in system settings.',
  'defaultBrowser.unknown': 'Cannot tell{detail}',
  'defaultBrowser.openSettings': 'Open system settings',
  'defaultBrowser.opening': 'Opening…',
  'defaultBrowser.opened': 'The system “Default apps” page is open. Choose Aster there, come back, and the state will refresh itself.',
  'defaultBrowser.cannotOpen': 'This platform cannot open the settings page.',
  'defaultBrowser.readFailed': 'Could not read'`
  ]
])
console.log('done')

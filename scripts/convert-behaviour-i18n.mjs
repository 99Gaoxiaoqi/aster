// Convert behaviour-settings.tsx, leaving the inline-<code> hint for a rich-text pass (see ALLOWED in the gate).
import { readFileSync, writeFileSync } from 'node:fs'

const fail = (m) => {
  console.error(m)
  process.exit(1)
}
const edit = (file, pairs) => {
  const original = readFileSync(file, 'utf8')
  const missing = pairs.filter(([from]) => !original.includes(from)).map(([from]) => from.slice(0, 70))
  if (missing.length > 0) fail(`${file}: anchors not found, nothing written:\n  ` + missing.join('\n  '))
  let next = original
  for (const [from, to] of pairs) next = next.split(from).join(to)
  if (next === original) fail(`${file}: no change`)
  writeFileSync(file, next)
  console.log('  edited ' + file)
}

edit('src/renderer/src/behaviour-settings.tsx', [
  ["import type { ReactElement } from 'react'", "import type { ReactElement } from 'react'\n\nimport { useTranslate } from './use-i18n'"],
  ['export function BehaviourSettings(): ReactElement {', 'export function BehaviourSettings(): ReactElement {\n  const t = useTranslate()'],
  ["if (!cancelled) setError('读取设置失败')", "if (!cancelled) setError(t('behaviour.readFailed'))"],
  ["setError('保存失败')", "setError(t('behaviour.saveFailed'))"],
  ["{error ?? '读取中…'}", "{error ?? t('behaviour.reading')}"],
  ['<h3>行为</h3>', "<h3>{t('behaviour.title')}</h3>"],
  ['<span>整理标签标题</span>', "<span>{t('behaviour.tidyTitles')}</span>"],
  ['aria-label="整理标签标题"', "aria-label={t('behaviour.tidyTitles')}"],
  ['<small>去掉标题里的未读计数和站点后缀；对之后打开的页面生效。</small>', "<small>{t('behaviour.tidyTitlesHint')}</small>"],
  ['<span>整理下载文件名</span>', "<span>{t('behaviour.tidyDownloads')}</span>"],
  ['aria-label="整理下载文件名"', "aria-label={t('behaviour.tidyDownloads')}"],
  ['<small>去掉文件名里的站点前缀和重复扩展名。</small>', "<small>{t('behaviour.tidyDownloadsHint')}</small>"],
  ['<span>空闲标签自动清理</span>', "<span>{t('behaviour.idleCleanup')}</span>"],
  ['aria-label="空闲标签自动清理"', "aria-label={t('behaviour.idleCleanup')}"],
  ['<small>只清理未被固定的标签；固定的标签永远不动。</small>', "<small>{t('behaviour.idleCleanupHint')}</small>"],
  ['<span>链接路由</span>', "<span>{t('behaviour.routes')}</span>"],
  ['aria-label="链接路由"', "aria-label={t('behaviour.routes')}"],
  ['<option value="off">关</option>', "<option value=\"off\">{t('behaviour.off')}</option>"],
  ['<option value="on">开</option>', "<option value=\"on\">{t('behaviour.on')}</option>"],
  ['<option value="0">不清理</option>', "<option value=\"0\">{t('behaviour.never')}</option>"],
  ['<option value="30">30 分钟</option>', "<option value=\"30\">{t('behaviour.minutes', { count: 30 })}</option>"],
  ['<option value="60">1 小时</option>', "<option value=\"60\">{t('behaviour.hours', { count: 1 })}</option>"],
  ['<option value="180">3 小时</option>', "<option value=\"180\">{t('behaviour.hours', { count: 3 })}</option>"],
  ['{error === null && savedAt > 0 ? <p className="hint">已保存</p> : null}', "{error === null && savedAt > 0 ? <p className=\"hint\">{t('behaviour.saved')}</p> : null}"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'mcp.reloadFailed': '重新加载失败'",
    `  'mcp.reloadFailed': '重新加载失败',
  'behaviour.title': '行为',
  'behaviour.reading': '读取中…',
  'behaviour.readFailed': '读取设置失败',
  'behaviour.saveFailed': '保存失败',
  'behaviour.saved': '已保存',
  'behaviour.tidyTitles': '整理标签标题',
  'behaviour.tidyTitlesHint': '去掉标题里的未读计数和站点后缀；对之后打开的页面生效。',
  'behaviour.tidyDownloads': '整理下载文件名',
  'behaviour.tidyDownloadsHint': '去掉文件名里的站点前缀和重复扩展名。',
  'behaviour.idleCleanup': '空闲标签自动清理',
  'behaviour.idleCleanupHint': '只清理未被固定的标签；固定的标签永远不动。',
  'behaviour.routes': '链接路由',
  'behaviour.off': '关',
  'behaviour.on': '开',
  'behaviour.never': '不清理',
  'behaviour.minutes': '{count} 分钟',
  'behaviour.hours': '{count} 小时'`
  ],
  [
    "  'mcp.reloadFailed': 'Reload failed'",
    `  'mcp.reloadFailed': 'Reload failed',
  'behaviour.title': 'Behaviour',
  'behaviour.reading': 'Reading…',
  'behaviour.readFailed': 'Could not read the settings',
  'behaviour.saveFailed': 'Could not save',
  'behaviour.saved': 'Saved',
  'behaviour.tidyTitles': 'Tidy tab titles',
  'behaviour.tidyTitlesHint': 'Strips unread counts and site suffixes from titles; applies to pages opened afterwards.',
  'behaviour.tidyDownloads': 'Tidy download filenames',
  'behaviour.tidyDownloadsHint': 'Strips the site prefix and duplicated extensions from filenames.',
  'behaviour.idleCleanup': 'Clean up idle tabs automatically',
  'behaviour.idleCleanupHint': 'Only unpinned tabs are cleaned up; pinned tabs are never touched.',
  'behaviour.routes': 'Link routes',
  'behaviour.off': 'Off',
  'behaviour.on': 'On',
  'behaviour.never': 'Never',
  'behaviour.minutes': '{count} minutes',
  'behaviour.hours': '{count} hours'`
  ]
])
console.log('done')

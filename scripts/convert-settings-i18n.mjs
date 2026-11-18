// Convert settings.tsx. Every anchor is validated before anything is written.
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

edit('src/renderer/src/settings.tsx', [
  // The theme options were a module-level array of labels; they become keys the component translates.
  [
    "  { value: 'system', label: '跟随系统' },\n  { value: 'light', label: '浅色' },\n  { value: 'dark', label: '深色' }",
    "  { value: 'system', label: 'theme.system' },\n  { value: 'light', label: 'theme.light' },\n  { value: 'dark', label: 'theme.dark' }"
  ],
  ["if (!cancelled) setError('设置尚未就绪：主进程还没有初始化设置存储')", "if (!cancelled) setError(t('settings.notReady'))"],
  ['setError(`读取设置失败：${readableError(failure)}`)', "setError(t('settings.readFailed', { detail: readableError(failure) }))"],
  ['<div aria-label="设置" aria-modal="true" className="dialog" role="dialog">', "<div aria-label={t('settings.title')} aria-modal=\"true\" className=\"dialog\" role=\"dialog\">"],
  ['<h2>设置</h2>', "<h2>{t('settings.title')}</h2>"],
  ["{error ?? '读取中…'}", "{error ?? t('settings.reading')}"],
  ['type="button">关闭</button>', "type=\"button\">{t('settings.close')}</button>"],
  ["setError('设置尚未就绪：主进程还没有初始化设置存储')", "setError(t('settings.notReady'))"],
  ['setError(`保存失败：${readableError(failure)}`)', "setError(t('settings.saveFailed', { detail: readableError(failure) }))"],
  ['<span>主题</span>', "<span>{t('settings.theme')}</span>"],
  ['<small>界面配色的深浅。跟随系统时由操作系统决定。</small>', "<small>{t('settings.themeHint')}</small>"],
  ['<span>字号</span>', "<span>{t('settings.fontScale')}</span>"],
  ['aria-label="字号"', "aria-label={t('settings.fontScale')}"],
  ['<small>只影响界面文字，不影响网页内容。</small>', "<small>{t('settings.fontScaleHint')}</small>"],
  ['<span>新标签页</span>', "<span>{t('settings.newTab')}</span>"],
  ['aria-label="新标签页"', "aria-label={t('settings.newTab')}"],
  ['placeholder="留空则用内置新标签页"', "placeholder={t('settings.newTabPlaceholder')}"],
  ['<small>新建标签时打开的地址；留空则用内置页。</small>', "<small>{t('settings.newTabHint')}</small>"],
  ['<span>主页</span>', "<span>{t('settings.homepage')}</span>"],
  ['aria-label="主页"', "aria-label={t('settings.homepage')}"],
  ['placeholder="留空表示与新标签页相同"', "placeholder={t('settings.homepagePlaceholder')}"],
  ['<span>Agent 面板</span>', "<span>{t('settings.agentPanel')}</span>"],
  ['aria-label="启动时打开 Agent 面板"', "aria-label={t('settings.agentPanelLabel')}"],
  ['<option value="open">启动时打开</option>', "<option value=\"open\">{t('settings.agentOpen')}</option>"],
  ['<option value="closed">启动时收起</option>', "<option value=\"closed\">{t('settings.agentClosed')}</option>"],
  ['{!error && savedAt > 0 ? <p className="hint">已保存</p> : null}', "{!error && savedAt > 0 ? <p className=\"hint\">{t('settings.saved')}</p> : null}"],
  ['<button className="primary" onClick={close} type="button">完成</button>', "<button className=\"primary\" onClick={close} type=\"button\">{t('settings.done')}</button>"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'behaviour.lineError': '第 {line} 行：{error}'",
    `  'behaviour.lineError': '第 {line} 行：{error}',
  'settings.title': '设置',
  'settings.reading': '读取中…',
  'settings.close': '关闭',
  'settings.done': '完成',
  'settings.saved': '已保存',
  'settings.notReady': '设置尚未就绪：主进程还没有初始化设置存储',
  'settings.readFailed': '读取设置失败：{detail}',
  'settings.saveFailed': '保存失败：{detail}',
  'settings.theme': '主题',
  'settings.themeHint': '界面配色的深浅。跟随系统时由操作系统决定。',
  'settings.fontScale': '字号',
  'settings.fontScaleHint': '只影响界面文字，不影响网页内容。',
  'settings.newTab': '新标签页',
  'settings.newTabPlaceholder': '留空则用内置新标签页',
  'settings.newTabHint': '新建标签时打开的地址；留空则用内置页。',
  'settings.homepage': '主页',
  'settings.homepagePlaceholder': '留空表示与新标签页相同',
  'settings.agentPanel': 'Agent 面板',
  'settings.agentPanelLabel': '启动时打开 Agent 面板',
  'settings.agentOpen': '启动时打开',
  'settings.agentClosed': '启动时收起',
  'theme.system': '跟随系统',
  'theme.light': '浅色',
  'theme.dark': '深色'`
  ],
  [
    "  'behaviour.lineError': 'Line {line}: {error}'",
    `  'behaviour.lineError': 'Line {line}: {error}',
  'settings.title': 'Settings',
  'settings.reading': 'Reading…',
  'settings.close': 'Close',
  'settings.done': 'Done',
  'settings.saved': 'Saved',
  'settings.notReady': 'Settings are not ready yet: the main process has not built its store',
  'settings.readFailed': 'Could not read the settings: {detail}',
  'settings.saveFailed': 'Could not save: {detail}',
  'settings.theme': 'Theme',
  'settings.themeHint': 'How light or dark the interface is. Following the system leaves it to the operating system.',
  'settings.fontScale': 'Text size',
  'settings.fontScaleHint': 'Affects the interface text only, never page content.',
  'settings.newTab': 'New tab',
  'settings.newTabPlaceholder': 'Leave empty to use the built-in page',
  'settings.newTabHint': 'The address opened for a new tab; empty means the built-in page.',
  'settings.homepage': 'Homepage',
  'settings.homepagePlaceholder': 'Leave empty to match the new tab page',
  'settings.agentPanel': 'Agent panel',
  'settings.agentPanelLabel': 'Open the agent panel at startup',
  'settings.agentOpen': 'Open at startup',
  'settings.agentClosed': 'Start closed',
  'theme.system': 'Follow the system',
  'theme.light': 'Light',
  'theme.dark': 'Dark'`
  ]
])
console.log('done')

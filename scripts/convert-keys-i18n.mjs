// Convert keybinding-settings.tsx to catalog keys.
import { readFileSync, writeFileSync } from 'node:fs'

const fail = (m) => {
  console.error(m)
  process.exit(1)
}
const edit = (file, pairs) => {
  const original = readFileSync(file, 'utf8')
  let next = original
  const missing = pairs.filter(([from]) => !next.includes(from)).map(([from]) => from.slice(0, 70))
  if (missing.length > 0) fail(`${file}: anchors not found, nothing written:\n  ` + missing.join('\n  '))
  for (const [from, to] of pairs) next = next.split(from).join(to)
  if (next === original) fail(`${file}: no change`)
  writeFileSync(file, next)
  console.log('  edited ' + file)
}

edit('src/renderer/src/keybinding-settings.tsx', [
  ["import type { ReactElement } from 'react'", "import type { ReactElement } from 'react'\n\nimport { useTranslate } from './use-i18n'"],
  ['export function KeybindingSettings(): ReactElement {', 'export function KeybindingSettings(): ReactElement {\n  const t = useTranslate()'],
  ["if (!cancelled) setError('读不到快捷键设置')", "if (!cancelled) setError(t('keys.readFailed'))"],
  ["setError(result.reason ?? '保存失败')", "setError(result.reason ?? t('keys.saveFailed'))"],
  ["setError('保存失败')", "setError(t('keys.saveFailed'))"],
  ["{error ?? '读取中…'}", "{error ?? t('keys.reading')}"],
  ['<h3>快捷键</h3>', "<h3>{t('keys.title')}</h3>"],
  [
    '        点一行右边的键位，然后按下新的组合键。Esc 取消，Backspace 清掉这个快捷键（清掉是记住了「不要键」，\n        不是恢复默认）。',
    "        {t('keys.hint')}"
  ],
  ["{armed === row.id ? '按下新的组合键…' : (row.override ?? row.accelerator ?? '（没有）')}", "{armed === row.id ? t('keys.armed') : (row.override ?? row.accelerator ?? t('keys.none'))}"],
  ['                恢复默认', "                {t('keys.reset')}"],
  ['{saved ? <p className="hint">已保存，现在就生效。</p> : null}', "{saved ? <p className=\"hint\">{t('keys.saved')}</p> : null}"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'defaultBrowser.readFailed': '读取失败'",
    `  'defaultBrowser.readFailed': '读取失败',
  'keys.title': '快捷键',
  'keys.hint': '点一行右边的键位，然后按下新的组合键。Esc 取消，Backspace 清掉这个快捷键（清掉是记住了「不要键」，不是恢复默认）。',
  'keys.reading': '读取中…',
  'keys.armed': '按下新的组合键…',
  'keys.none': '（没有）',
  'keys.reset': '恢复默认',
  'keys.saved': '已保存，现在就生效。',
  'keys.readFailed': '读不到快捷键设置',
  'keys.saveFailed': '保存失败'`
  ],
  [
    "  'defaultBrowser.readFailed': 'Could not read'",
    `  'defaultBrowser.readFailed': 'Could not read',
  'keys.title': 'Keyboard shortcuts',
  'keys.hint': 'Click the key on a row, then press the new combination. Esc cancels; Backspace clears the shortcut (clearing records “no key”, not a reset to default).',
  'keys.reading': 'Reading…',
  'keys.armed': 'Press the new combination…',
  'keys.none': '(none)',
  'keys.reset': 'Reset to default',
  'keys.saved': 'Saved, and in effect now.',
  'keys.readFailed': 'Could not read the shortcut settings',
  'keys.saveFailed': 'Could not save'`
  ]
])
console.log('done')

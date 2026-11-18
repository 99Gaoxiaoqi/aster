// Convert three small files to catalog keys, validating every anchor before writing.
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

// ---- update-settings.tsx
edit('src/renderer/src/update-settings.tsx', [
  ["import type { ReactElement } from 'react'", "import type { ReactElement } from 'react'\n\nimport { useTranslate } from './use-i18n'"],
  ['export function UpdateSettings(): ReactElement {', 'export function UpdateSettings(): ReactElement {\n  const t = useTranslate()'],
  ["setText(result.ok ? (result.text ?? '') : (result.reason ?? '没查成'))", "setText(result.ok ? (result.text ?? '') : (result.reason ?? t('update.checkFailed')))"],
  ["setText('没查成')", "setText(t('update.checkFailed'))"],
  ['<h3>版本与更新</h3>', "<h3>{t('update.title')}</h3>"],
  ["当前版本 {version === '' ? '读取中…' : version}。这里只**检查**，不会自己下载或安装：有新版就给你链接，\n        装的时候手动运行安装包。", "{t('update.current', { version: version === '' ? t('update.reading') : version })}"],
  ['<span>更新源</span>', "<span>{t('update.feed')}</span>"],
  [
    '<small>任何返回 JSON 的地址都行，认得 `version`/`url`/`notes` 或 GitHub 的 `tag_name`/`html_url`/`body`。</small>',
    "<small>{t('update.feedHint')}</small>"
  ],
  ["{busy ? '检查中…' : '检查更新'}", "{busy ? t('update.checking') : t('update.check')}"]
])

// ---- route-lines.ts
edit('src/renderer/src/route-lines.ts', [
  ['if (arrow < 0) return { error: `缺少 "->"：${trimmed}` }', "if (arrow < 0) return { error: missingArrow(trimmed) }"],
  ["if (pattern === '') return { error: '左边（匹配规则）不能为空' }", "if (pattern === '') return { error: EMPTY_PATTERN }"],
  ["if (target === '') return { error: 'rewrite 后面要跟目标地址' }", "if (target === '') return { error: EMPTY_REWRITE_TARGET }"],
  ['return { error: `右边只能是 external 或 rewrite:<目标>，收到 "${right}"` }', 'return { error: badRightSide(right) }']
])

// ---- chrome.tsx
edit('src/renderer/src/chrome.tsx', [
  ['aria-label="隐私标签页"', "aria-label={t('chrome.privateLabel')}"],
  ['title="这一页用的是内存会话：不写历史、不写活动记录、不进会话恢复"', "title={t('chrome.privateTitle')}"],
  ['aria-label="已静音"', "aria-label={t('chrome.mutedLabel')}"],
  ['title="这个标签已静音"', "title={t('chrome.mutedTitle')}"],
  ['<div className="group-label">分组暂时不可用，已按平铺显示</div>', "<div className=\"group-label\">{t('chrome.groupsUnavailable')}</div>"]
])
console.log('done')

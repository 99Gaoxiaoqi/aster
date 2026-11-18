// Convert mcp-settings.tsx to catalog keys. One file at a time, validated before writing.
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

edit('src/renderer/src/mcp-settings.tsx', [
  ["import type { ReactElement } from 'react'", "import type { ReactElement } from 'react'\n\nimport { useTranslate } from './use-i18n'"],
  ['export function McpSettings(): ReactElement {', 'export function McpSettings(): ReactElement {\n  const t = useTranslate()'],
  ["if (!cancelled) setError('读取失败')", "if (!cancelled) setError(t('mcp.readFailed'))"],
  ["setError('重新加载失败')", "setError(t('mcp.reloadFailed'))"],
  ['<h3>外部工具</h3>', "<h3>{t('mcp.title')}</h3>"],
  [
    '        在 <code>%APPDATA%\\Aster\\mcp.json</code> 里列出 MCP 服务，保存后点重新加载。一个服务要么是本地命令\n        （<code>command</code>），要么是一个 <code>http(s)</code> 地址（<code>url</code>），不能两个都写。\n        它的工具会出现在 Agent 的工具列表里，名字以 <code>mcp__</code> 开头。',
    '        {t(\'mcp.intro\')}'
  ],
  ["{error ?? '读取中…'}", "{error ?? t('mcp.reading')}"],
  ['          配置有问题：{state.problem}', "          {t('mcp.problem', { problem: state.problem })}"],
  ['<p className="hint">没有配置外部工具。只用内置工具时不需要它。</p>', "<p className=\"hint\">{t('mcp.empty')}</p>"],
  [
    "{server.status === 'ready' ? '就绪' : server.status === 'starting' ? '启动中' : server.status === 'failed' ? '失败' : '已停止'}",
    "{t('mcp.status.' + server.status)}"
  ],
  ["{busy ? '重新加载中…' : '重新加载'}", "{busy ? t('mcp.reloading') : t('mcp.reload')}"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'update.checkFailed': '没查成'",
    `  'update.checkFailed': '没查成',
  'mcp.title': '外部工具',
  'mcp.intro': '在 %APPDATA%\\\\Aster\\\\mcp.json 里列出 MCP 服务，保存后点重新加载。一个服务要么是本地命令（command），要么是一个 http(s) 地址（url），不能两个都写。它的工具会出现在 Agent 的工具列表里，名字以 mcp__ 开头。',
  'mcp.reading': '读取中…',
  'mcp.problem': '配置有问题：{problem}',
  'mcp.empty': '没有配置外部工具。只用内置工具时不需要它。',
  'mcp.status.ready': '就绪',
  'mcp.status.starting': '启动中',
  'mcp.status.failed': '失败',
  'mcp.status.stopped': '已停止',
  'mcp.reload': '重新加载',
  'mcp.reloading': '重新加载中…',
  'mcp.readFailed': '读取失败',
  'mcp.reloadFailed': '重新加载失败'`
  ],
  [
    "  'update.checkFailed': 'The check did not complete'",
    `  'update.checkFailed': 'The check did not complete',
  'mcp.title': 'External tools',
  'mcp.intro': 'List MCP servers in %APPDATA%\\\\Aster\\\\mcp.json, save, then press reload. A server is either a local command (command) or an http(s) URL (url), never both. Its tools appear in the agent tool list prefixed with mcp__.',
  'mcp.reading': 'Reading…',
  'mcp.problem': 'There is a problem with the configuration: {problem}',
  'mcp.empty': 'No external tools configured. Nothing is needed if you only use the built-in ones.',
  'mcp.status.ready': 'Ready',
  'mcp.status.starting': 'Starting',
  'mcp.status.failed': 'Failed',
  'mcp.status.stopped': 'Stopped',
  'mcp.reload': 'Reload',
  'mcp.reloading': 'Reloading…',
  'mcp.readFailed': 'Could not read',
  'mcp.reloadFailed': 'Reload failed'`
  ]
])
console.log('done')

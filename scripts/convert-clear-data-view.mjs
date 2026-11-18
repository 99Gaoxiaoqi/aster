// Convert clear-data-settings.tsx: literal key tables (so the catalog gate can see every key) plus t().
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'src/renderer/src/clear-data-settings.tsx'
const original = readFileSync(FILE, 'utf8')

const pairs = [
  [
    "import { CLEAR_COPY, CLEAR_KINDS, type ClearCounts, type ClearKind } from '../../shared/clear-data'",
    "import { CLEAR_KINDS, type ClearCounts, type ClearKind } from '../../shared/clear-data'\nimport { useTranslate } from './use-i18n'\n\n/**\n * Which catalog key names each kind.\n *\n * Literal strings in a table, not `t('clear.' + kind + '.title')`: a computed key is invisible to the catalog\n * gate, so a typo would ship as a `⟦missing:…⟧` marker that no test looked for. Three of these in a row is the\n * same argument the theme picker already made.\n */\nconst TITLE_KEY: Record<ClearKind, string> = {\n  history: 'clear.history.title',\n  activity: 'clear.activity.title',\n  cookies: 'clear.cookies.title',\n  cache: 'clear.cache.title'\n}\n\nconst COST_KEY: Record<ClearKind, string> = {\n  history: 'clear.history.cost',\n  activity: 'clear.activity.cost',\n  cookies: 'clear.cookies.cost',\n  cache: 'clear.cache.cost'\n}"
  ],
  [
    "const names = result.cleared.map((kind) => CLEAR_COPY[kind as ClearKind]?.title ?? kind).join('、')",
    "const names = result.cleared.map((kind) => t(TITLE_KEY[kind as ClearKind])).join(', ')"
  ],
  ["setMessage(names === '' ? '什么都没清。' : `已清除：${names}`)", "setMessage(names === '' ? t('clear.nothingCleared') : t('clear.cleared', { names }))"],
  [
    "setError(result.unknown.length > 0 ? `有不认识的选择：${result.unknown.join('、')}（那几个没清）` : null)",
    "setError(result.unknown.length > 0 ? t('clear.unknownKinds', { names: result.unknown.join(', ') }) : null)"
  ],
  ["setError('清除失败')", "setError(t('clear.failed'))"],
  ['<h3>清除浏览数据</h3>', "<h3>{t('clear.title')}</h3>"],
  [
    '<p className="hint">每一项单独选，因为它们的代价不一样：Cookie 会让你在每个网站退出登录。</p>',
    '<p className="hint">{t(\'clear.intro\')}</p>'
  ],
  [
    "                {CLEAR_COPY[kind].title}\n                {counts === null ? '' : `：${counts[kind] ?? 0} ${kind === 'cache' ? 'MB' : '条'}`}",
    "                {t(TITLE_KEY[kind])}\n                {counts === null\n                  ? ''\n                  : t('clear.rowCount', {\n                      count: counts[kind] ?? 0,\n                      unit: kind === 'cache' ? t('clear.unit.megabytes') : t('clear.unit.items')\n                    })}"
  ],
  ['<small>{CLEAR_COPY[kind].cost}</small>', "<small>{t(COST_KEY[kind])}</small>"],
  [
    "{confirming ? `确定清除：${selected.map((kind) => CLEAR_COPY[kind].title).join('、')}` : '清除选中的'}",
    "{confirming\n          ? t('clear.confirmNamed', { names: selected.map((kind) => t(TITLE_KEY[kind])).join(', ') })\n          : t('clear.confirmButton')}"
  ]
]

const missing = pairs.filter(([from]) => !original.includes(from)).map(([from]) => from.slice(0, 70))
if (missing.length > 0) {
  console.error('anchors not found, nothing written:\n  ' + missing.join('\n  '))
  process.exit(1)
}

let next = original
for (const [from, to] of pairs) next = next.split(from).join(to)

if (!next.includes('const t = useTranslate()')) {
  // The hook has to land in the same pass as the strings - twice tonight a conversion shipped t() calls with
  // no translator in scope, and both times only the typecheck noticed.
  const anchor = 'export function ClearDataSettings'
  const at = next.indexOf(anchor)
  if (at < 0) {
    console.error('component signature not found - refusing')
    process.exit(1)
  }
  const brace = next.indexOf('{', at)
  const eol = next.includes('\r\n') ? '\r\n' : '\n'
  next = next.slice(0, brace + 1) + eol + '  const t = useTranslate()' + next.slice(brace + 1)
}

if (next === original) {
  console.error('no change - refusing to report success')
  process.exit(1)
}
writeFileSync(FILE, next)
console.log('  converted ' + FILE)

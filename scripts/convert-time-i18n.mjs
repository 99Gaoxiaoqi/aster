// Move describeAge's Chinese into the catalogs, and thread a translator through its two call sites.
import { readFileSync, writeFileSync } from 'node:fs'

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const edit = (file, pairs) => {
  const original = readFileSync(file, 'utf8')
  let next = original
  for (const [from, to] of pairs) {
    if (!next.includes(from)) fail(`${file}: anchor not found -> ${from.slice(0, 60)}`)
    next = next.replace(from, to)
  }
  if (next === original) fail(`${file}: no change`)
  writeFileSync(file, next)
  console.log(`  edited ${file}`)
}

// 1. relative-time: the function no longer owns any words.
writeFileSync(
  'src/renderer/src/relative-time.ts',
  `/**
 * "How long ago", in words.
 *
 * Coarse on purpose: an exact timestamp invites the reader to believe it is precise, while what they
 * need to know is "recently" versus "months ago".
 *
 * The words come from the caller. Keeping them here would mean this function is the one place that
 * cannot be translated, and it is used by two surfaces - so it would pin both of them to one language.
 */

export type Translate = (key: string, params?: Record<string, string | number>) => string

export const describeAge = (updatedAt: number, now: number, t: Translate): string => {
  const minutes = Math.floor(Math.max(0, now - updatedAt) / 60000)
  if (minutes < 1) return t('age.justNow')
  if (minutes < 60) return t('age.minutes', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('age.hours', { count: hours })
  return t('age.days', { count: Math.floor(hours / 24) })
}
`
)
console.log('  rewrote src/renderer/src/relative-time.ts')

// 2. catalogs.
edit('src/renderer/src/messages.ts', [
  [
    "  'toolbar.empty': '没有可固定的动作了'",
    "  'toolbar.empty': '没有可固定的动作了',\n  'age.justNow': '刚刚',\n  'age.minutes': '{count} 分钟前',\n  'age.hours': '{count} 小时前',\n  'age.days': '{count} 天前'"
  ],
  [
    "  'toolbar.empty': 'Nothing left to pin'",
    "  'toolbar.empty': 'Nothing left to pin',\n  'age.justNow': 'just now',\n  'age.minutes': '{count} min ago',\n  'age.hours': '{count} h ago',\n  'age.days': '{count} d ago'"
  ]
])

// 3. the two call sites pass the translator they already have.
edit('src/renderer/src/permissions-view.tsx', [
  ["import { describeAge } from './relative-time'", "import { describeAge } from './relative-time'\nimport { useTranslate } from './use-i18n'"],
  ['{describeAge(row.updatedAt, now)}', '{describeAge(row.updatedAt, now, t)}']
])
edit('src/renderer/src/skills-view.tsx', [
  ["import { describeAge } from './relative-time'", "import { describeAge } from './relative-time'\nimport { useTranslate } from './use-i18n'"],
  ['{describeAge(row.updatedAt, now)}', '{describeAge(row.updatedAt, now, t)}']
])

// 4. the test pins the thresholds through a stub translator, so it still checks the rounding rule.
edit('tests/permissions-list.test.ts', [
  [
    "import { describeAge } from '../src/renderer/src/relative-time.js'",
    "import { describeAge } from '../src/renderer/src/relative-time.js'\n\n// The words are the catalog's job; what this file checks is where the boundaries sit.\nconst zh = (key: string, params?: Record<string, string | number>): string => {\n  const table: Record<string, string> = {\n    'age.justNow': '刚刚',\n    'age.minutes': '{count} 分钟前',\n    'age.hours': '{count} 小时前',\n    'age.days': '{count} 天前'\n  }\n  const template = table[key] ?? '⟦missing:' + key + '⟧'\n  return params === undefined ? template : template.replace(/\\{(\\w+)\\}/g, (_w, name: string) => String(params[name] ?? ''))\n}"
  ]
])
edit('tests/permissions-list.test.ts', [
  ["assert.equal(describeAge(now - 30_000, now), '刚刚')", "assert.equal(describeAge(now - 30_000, now, zh), '刚刚')"],
  ["assert.equal(describeAge(now - 5 * 60_000, now), '5 分钟前')", "assert.equal(describeAge(now - 5 * 60_000, now, zh), '5 分钟前')"],
  ["assert.equal(describeAge(now - 3 * 3_600_000, now), '3 小时前')", "assert.equal(describeAge(now - 3 * 3_600_000, now, zh), '3 小时前')"],
  ["assert.equal(describeAge(now - 2 * 86_400_000, now), '2 天前')", "assert.equal(describeAge(now - 2 * 86_400_000, now, zh), '2 天前')"],
  ["assert.equal(describeAge(now + 180_000, now), '刚刚')", "assert.equal(describeAge(now + 180_000, now, zh), '刚刚')"]
])
console.log('done')

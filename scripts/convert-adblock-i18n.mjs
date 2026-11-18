// Convert adblock-settings.tsx to catalog keys.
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
    next = next.replace(from, to)
  }
  if (next === original) fail(`${file}: no change`)
  writeFileSync(file, next)
  console.log('  edited ' + file)
}

edit('src/renderer/src/adblock-settings.tsx', [
  ["setNotice('保存失败')", "setNotice(t('adblock.saveFailed'))"],
  ["setNotice('这不像一个站点：需要域名，例如 example.com')", "setNotice(t('adblock.badSite'))"],
  [
    "setNotice(result.reason === 'full' ? '例外列表已满（' + ALLOWLIST_LIMIT + ' 个）' : '这个站点已经在列表里')",
    "setNotice(result.reason === 'full' ? t('adblock.listFull', { limit: ALLOWLIST_LIMIT }) : t('adblock.alreadyListed'))"
  ],
  ['aria-label="广告拦截"', "aria-label={t('adblock.section')}"],
  ['<span>启用广告拦截</span>', "<span>{t('adblock.enable')}</span>"],
  [
    '<p className="adblock-status">尚未读到当前设置（后台没有响应）</p>',
    "<p className=\"adblock-status\">{t('adblock.notRead')}</p>"
  ],
  [
    'placeholder="允许显示广告的站点，例如 example.com"',
    "placeholder={t('adblock.sitePlaceholder')}"
  ],
  ['          加入例外', "          {t('adblock.addException')}"],
  ['              移除', "              {t('adblock.remove')}"],
  ['<li className="adblock-empty">还没有站点例外</li>', "<li className=\"adblock-empty\">{t('adblock.noExceptions')}</li>"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'skills.emptyDraft': '内容为空，未保存'",
    `  'skills.emptyDraft': '内容为空，未保存',
  'adblock.section': '广告拦截',
  'adblock.enable': '启用广告拦截',
  'adblock.notRead': '尚未读到当前设置（后台没有响应）',
  'adblock.sitePlaceholder': '允许显示广告的站点，例如 example.com',
  'adblock.addException': '加入例外',
  'adblock.remove': '移除',
  'adblock.noExceptions': '还没有站点例外',
  'adblock.saveFailed': '保存失败',
  'adblock.badSite': '这不像一个站点：需要域名，例如 example.com',
  'adblock.listFull': '例外列表已满（{limit} 个）',
  'adblock.alreadyListed': '这个站点已经在列表里'`
  ],
  [
    "  'skills.emptyDraft': 'Empty content, not saved'",
    `  'skills.emptyDraft': 'Empty content, not saved',
  'adblock.section': 'Ad blocking',
  'adblock.enable': 'Enable ad blocking',
  'adblock.notRead': 'Current settings not read yet (the background did not answer)',
  'adblock.sitePlaceholder': 'Sites allowed to show ads, e.g. example.com',
  'adblock.addException': 'Add exception',
  'adblock.remove': 'Remove',
  'adblock.noExceptions': 'No site exceptions yet',
  'adblock.saveFailed': 'Could not save',
  'adblock.badSite': 'That is not a site: a domain is needed, e.g. example.com',
  'adblock.listFull': 'The exception list is full ({limit})',
  'adblock.alreadyListed': 'That site is already in the list'`
  ]
])
console.log('done')

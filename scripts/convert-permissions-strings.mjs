// The remaining literal strings in permissions-view.tsx, plus the catalog entries they need.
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

edit('src/renderer/src/permissions-view.tsx', [
  ["setNotice('读取失败：后台没有响应')", "setNotice(t('permission.readFailed'))"],
  ["setNotice('撤销失败，列表未改变')", "setNotice(t('permission.revokeFailed'))"],
  ['aria-label="站点权限"', "aria-label={t('permission.section')}"],
  ['<p className="permissions-status">正在读取…</p>', "<p className=\"permissions-status\">{t('permission.reading')}</p>"],
  [
    '<p className="permissions-empty">还没有记住任何站点权限。勾选「记住这个选择」后，授权才会出现在这里。</p>',
    "<p className=\"permissions-empty\">{t('permission.empty')}</p>"
  ],
  ['                  撤销', "                  {t('permission.revoke')}"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'age.days': '{count} 天前'",
    `  'age.days': '{count} 天前',
  'permission.section': '站点权限',
  'permission.reading': '正在读取…',
  'permission.empty': '还没有记住任何站点权限。勾选「记住这个选择」后，授权才会出现在这里。',
  'permission.readFailed': '读取失败：后台没有响应',
  'permission.revokeFailed': '撤销失败，列表未改变',
  'permission.revoke': '撤销',
  'permission.action.send': '发送',
  'permission.action.post': '发布',
  'permission.action.submit': '提交表单',
  'permission.action.pay': '支付',
  'permission.action.delete': '删除',
  'permission.action.upload': '上传'`
  ],
  [
    "  'age.days': '{count} d ago'",
    `  'age.days': '{count} d ago',
  'permission.section': 'Site permissions',
  'permission.reading': 'Reading…',
  'permission.empty': 'No site permissions remembered yet. A choice appears here once you tick "remember this".',
  'permission.readFailed': 'Could not read permissions: the background did not answer',
  'permission.revokeFailed': 'Could not revoke; the list is unchanged',
  'permission.revoke': 'Revoke',
  'permission.action.send': 'Send',
  'permission.action.post': 'Post',
  'permission.action.submit': 'Submit form',
  'permission.action.pay': 'Pay',
  'permission.action.delete': 'Delete',
  'permission.action.upload': 'Upload'`
  ]
])
console.log('done')

// Finish converting permissions-view.tsx: the action labels, the status lines, and the button.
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

// The action labels were a module-level map, so they cannot call a hook where they were defined.
edit('src/renderer/src/permissions-view.tsx', [
  [
    `const ACTION_LABEL: Record<string, string> = {
  send: '发送',
  post: '发布',
  submit: '提交表单',
  pay: '支付',
  delete: '删除',
  upload: '上传',
}`,
    `/** Action id → catalog key. The words live in the catalogs, next to every other word. */
const ACTION_KEY: Record<string, string> = {
  send: 'permission.action.send',
  post: 'permission.action.post',
  submit: 'permission.action.submit',
  pay: 'permission.action.pay',
  delete: 'permission.action.delete',
  upload: 'permission.action.upload'
}`
  ],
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

// The label lookup itself has to become a t() call at render time.
const source = readFileSync('src/renderer/src/permissions-view.tsx', 'utf8')
const labelLine = source.match(/.*ACTION_LABEL.*/)
if (labelLine === null) {
  console.log('  ACTION_LABEL already gone (converted earlier)')
} else {
  console.log('  still uses ACTION_LABEL: ' + labelLine[0].trim())
  edit('src/renderer/src/permissions-view.tsx', [
    [
      labelLine[0],
      labelLine[0].replace(/ACTION_LABEL\[([^\]]+)\](?: \?\? [^;]+)?/, (_whole, key) => {
        return `t(${'ACTION_KEY'}[${key}] ?? '')`
      })
    ]
  ])
}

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
  'permission.empty': 'No site permissions remembered yet. A choice shows up here once you tick "remember this".',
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

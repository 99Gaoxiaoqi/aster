// Convert skills-view.tsx to catalog keys.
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

edit('src/renderer/src/skills-view.tsx', [
  ["setNotice('读取失败：后台没有响应')", "setNotice(t('skills.readFailed'))"],
  ["setNotice('读取这个技能失败')", "setNotice(t('skills.openFailed'))"],
  ["setNotice('已保存')", "setNotice(t('skills.saved'))"],
  ["setNotice('保存失败，未写入')", "setNotice(t('skills.saveFailed'))"],
  ['aria-label="技能"', "aria-label={t('skills.section')}"],
  ['placeholder="按名字或路径筛选"', "placeholder={t('skills.filter')}"],
  ['<p className="skills-status">正在读取…</p>', "<p className=\"skills-status\">{t('skills.reading')}</p>"],
  ['<p className="skills-empty">还没有技能。</p>', "<p className=\"skills-empty\">{t('skills.empty')}</p>"],
  ['<p className="skills-empty">没有匹配的技能。</p>', "<p className=\"skills-empty\">{t('skills.noMatch')}</p>"],
  ['              保存', "              {t('skills.save')}"],
  ["? '没有改动'", "? t('skills.unchanged')"],
  ["? '内容为空，未保存'", "? t('skills.emptyDraft')"]
])

edit('src/renderer/src/messages.ts', [
  [
    "  'permission.action.upload': '上传'",
    `  'permission.action.upload': '上传',
  'skills.section': '技能',
  'skills.filter': '按名字或路径筛选',
  'skills.reading': '正在读取…',
  'skills.empty': '还没有技能。',
  'skills.noMatch': '没有匹配的技能。',
  'skills.readFailed': '读取失败：后台没有响应',
  'skills.openFailed': '读取这个技能失败',
  'skills.saved': '已保存',
  'skills.saveFailed': '保存失败，未写入',
  'skills.save': '保存',
  'skills.unchanged': '没有改动',
  'skills.emptyDraft': '内容为空，未保存'`
  ],
  [
    "  'permission.action.upload': 'Upload'",
    `  'permission.action.upload': 'Upload',
  'skills.section': 'Skills',
  'skills.filter': 'Filter by name or path',
  'skills.reading': 'Reading…',
  'skills.empty': 'No skills yet.',
  'skills.noMatch': 'No matching skills.',
  'skills.readFailed': 'Could not read: the background did not answer',
  'skills.openFailed': 'Could not open this skill',
  'skills.saved': 'Saved',
  'skills.saveFailed': 'Save failed; nothing was written',
  'skills.save': 'Save',
  'skills.unchanged': 'No changes',
  'skills.emptyDraft': 'Empty content, not saved'`
  ]
])
console.log('done')

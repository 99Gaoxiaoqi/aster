// Convert sidebar-toolbar.tsx's user-facing strings to t() calls. Fails loudly if any anchor is missing.
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'src/renderer/src/sidebar-toolbar.tsx'
const original = readFileSync(file, 'utf8')
let next = original

const edits = [
  [
    "import { useAction } from './command-palette'",
    "import { useAction } from './command-palette'\nimport { useTranslate } from './use-i18n'"
  ],
  ['aria-label="侧栏工具栏"', "aria-label={t('toolbar.label')}"],
  [
    "title={action.label + '（右键取消固定，拖动可重排）'}",
    "title={t('toolbar.pinHint', { label: action.label })}"
  ],
  [
    "title={full ? '工具栏已满（' + TOOLBAR_LIMIT + ' 个）' : '固定一个动作'}",
    "title={full ? t('toolbar.full', { limit: TOOLBAR_LIMIT }) : t('toolbar.add')}"
  ],
  ['aria-label="固定一个动作"', "aria-label={t('toolbar.add')}"],
  ['<span className="toolbar-menu-empty">没有可固定的动作了</span>', "<span className=\"toolbar-menu-empty\">{t('toolbar.empty')}</span>"]
]

for (const [from, to] of edits) {
  if (!next.includes(from)) {
    console.error('anchor not found, aborting before writing: ' + from)
    process.exit(1)
  }
  next = next.replace(from, to)
}

// The hook has to be called inside the component, next to the other hooks.
const hookAnchor = 'const available = ACTIONS.filter((action) => !pinned.includes(action.id))'
if (!next.includes(hookAnchor)) {
  console.error('hook anchor not found')
  process.exit(1)
}
next = next.replace(hookAnchor, "const t = useTranslate()\n  " + hookAnchor)

if (next === original) {
  console.error('no change')
  process.exit(1)
}
writeFileSync(file, next)
console.log('converted 5 strings and added the hook')

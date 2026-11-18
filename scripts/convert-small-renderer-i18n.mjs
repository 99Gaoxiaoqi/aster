// Convert the five remaining renderer files I own. Every anchor is validated across ALL files before a single
// byte is written: a partial batch is the hardest thing to debug, because some files look finished.
import { readFileSync, writeFileSync } from 'node:fs'

const plans = [
  {
    file: 'src/renderer/src/chrome.tsx',
    pairs: [
      [
        '<span aria-label="隐私标签页" className="tab-private" title="这一页用的是内存会话：不写历史、不写活动记录、不进会话恢复">',
        '<span aria-label={t(\'chrome.privateTabLabel\')} className="tab-private" title={t(\'chrome.privateTabHint\')}>'
      ],
      ['<span aria-label="已静音" className="tab-muted" title="这个标签已静音">', '<span aria-label={t(\'chrome.mutedLabel\')} className="tab-muted" title={t(\'chrome.mutedHint\')}>'],
      ['<div className="group-label">分组暂时不可用，已按平铺显示</div>', '<div className="group-label">{t(\'chrome.groupsUnavailable\')}</div>']
    ]
  },
  {
    file: 'src/renderer/src/command-palette.tsx',
    pairs: [
      ['aria-label="命令面板"', "aria-label={t('palette.label')}"],
      ['placeholder="输入命令或标签页标题，例如 新建、历史、接管"', "placeholder={t('palette.placeholder')}"],
      ['<li className="palette-empty">没有匹配的命令或标签页</li>', '<li className="palette-empty">{t(\'palette.empty\')}</li>']
    ]
  },
  {
    file: 'src/renderer/src/pins.tsx',
    pairs: [
      ['aria-label="固定页面"', "aria-label={t('pins.label')}"],
      ["aria-label={'取消固定 ' + pin.title}", "aria-label={t('pins.unpinLabel', { title: pin.title })}"],
      ['aria-label="固定当前标签页"', "aria-label={t('pins.pinCurrent')}"],
      ["{refused ? '无法固定此页' : '固定此页'}", "{refused ? t('pins.refused') : t('pins.pin')}"]
    ]
  },
  {
    file: 'src/renderer/src/peek.tsx',
    pairs: [['<div className="peek-placeholder">预览中…</div>', '<div className="peek-placeholder">{t(\'peek.placeholder\')}</div>']]
  },
  {
    file: 'src/renderer/src/context-menu.tsx',
    pairs: [['aria-label="上下文菜单"', "aria-label={t('menu.label')}"]]
  }
]

// Pass 1: every anchor must be present in its own file, or nothing is written anywhere.
const problems = []
for (const plan of plans) {
  const original = readFileSync(plan.file, 'utf8')
  for (const [from] of plan.pairs) {
    if (!original.includes(from)) problems.push(`${plan.file}: missing anchor -> ${from.slice(0, 60)}`)
  }
}
if (problems.length > 0) {
  console.error('anchors not found, NOTHING written:\n  ' + problems.join('\n  '))
  process.exit(1)
}

// Pass 2: write, and refuse a write that changed nothing (a silent no-op reads as success).
for (const plan of plans) {
  const original = readFileSync(plan.file, 'utf8')
  let next = original
  for (const [from, to] of plan.pairs) next = next.split(from).join(to)
  if (next === original) {
    console.error(`${plan.file}: no change - refusing to report success`)
    process.exit(1)
  }
  writeFileSync(plan.file, next)
  console.log('  converted ' + plan.file)
}

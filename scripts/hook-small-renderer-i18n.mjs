// Add the import and the hook to the five converted files. Anchors validated first; nothing written otherwise.
import { readFileSync, writeFileSync } from 'node:fs'

const IMPORT = "import { useTranslate } from './use-i18n'"
const HOOK = '  const t = useTranslate()'

/** `}) {` closing a multi-line signature, on either line ending. */
const SIDEBAR = 'export function Sidebar() {'

const plans = [
  {
    file: 'src/renderer/src/chrome.tsx',
    // Two components use t() here, so two hooks. TabRow's signature ends at `}) {`; the line ending may be
    // CRLF (this repo has both), so the anchor is matched as a pattern rather than a literal.
    inserts: [
      { anchor: /\}\)\s*\{\r?\n/, occurrence: 1, text: HOOK + '\n' },
      { anchor: 'export function Sidebar() {', occurrence: 1, text: null }
    ]
  },
  { file: 'src/renderer/src/command-palette.tsx', inserts: [{ anchor: 'export function CommandPalette({ onRun }: { onRun: (id: ActionId) => void }) {', occurrence: 1, text: null }] },
  { file: 'src/renderer/src/pins.tsx', inserts: [{ anchor: 'export function Pins(): ReactElement | null {', occurrence: 1, text: null }] },
  { file: 'src/renderer/src/peek.tsx', inserts: [{ anchor: 'export function Peek({ target, capture }: PeekProps): React.ReactElement | null {', occurrence: 1, text: null }] },
  { file: 'src/renderer/src/context-menu.tsx', inserts: [{ anchor: 'export function ContextMenu({ items, point, onPick, onClose }: {\n', occurrence: 1, text: null }] }
]

// The context menu's signature spans lines; find its body opener instead.
const contextMenu = readFileSync('src/renderer/src/context-menu.tsx', 'utf8')
const cmBody = /\n\}\)[^\n]*\{\n/.exec(contextMenu)
if (cmBody === null) {
  console.error('context-menu.tsx: could not find the body opener')
  process.exit(1)
}
plans[4].inserts = [{ anchor: cmBody[0], occurrence: 1, text: HOOK + '\n', prepend: true }]

for (const plan of plans) {
  const original = readFileSync(plan.file, 'utf8')
  if (original.includes(IMPORT) || original.includes('const t = useTranslate()')) {
    console.error(`${plan.file}: already has the import or the hook - refusing to add a second one`)
    process.exit(1)
  }
  for (const insert of plan.inserts) {
    const pattern = insert.anchor instanceof RegExp ? insert.anchor : new RegExp(insert.anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    if (!pattern.test(original)) {
      console.error(`${plan.file}: anchor missing -> ${String(insert.anchor).slice(0, 50)}`)
      process.exit(1)
    }
  }
}

for (const plan of plans) {
  const original = readFileSync(plan.file, 'utf8')
  // Import goes after the last existing single-line import, so the order stays readable.
  const lines = original.split('\n')
  let lastImport = -1
  lines.forEach((line, index) => {
    if (/^import .*from '.*'\s*$/.test(line)) lastImport = index
  })
  if (lastImport < 0) {
    console.error(`${plan.file}: no import lines found`)
    process.exit(1)
  }
  lines.splice(lastImport + 1, 0, IMPORT)

  let text = lines.join('\n')
  for (const insert of plan.inserts) {
    if (insert.anchor === SIDEBAR) {
      // Insert on the line after the opener, whatever the line ending is.
      text = text.replace(/export function Sidebar\(\) \{\r?\n/, (match) => match + insert.text)
      continue
    }
    if (insert.anchor instanceof RegExp) {
      if (!insert.anchor.test(text)) {
        console.error(`${plan.file}: pattern vanished between passes`)
        process.exit(1)
      }
      text = text.replace(insert.anchor, (match) => match + insert.text)
      continue
    }
    const at = text.indexOf(insert.anchor)
    if (at < 0) {
      console.error(`${plan.file}: anchor vanished between passes`)
      process.exit(1)
    }
    const cut = at + insert.anchor.length
    text = insert.prepend ? text.slice(0, at) + insert.text + text.slice(at) : text.slice(0, cut) + insert.text + text.slice(cut)
  }
  if (text === original) {
    console.error(`${plan.file}: no change - refusing to report success`)
    process.exit(1)
  }
  writeFileSync(plan.file, text)
  console.log('  hooked ' + plan.file)
}

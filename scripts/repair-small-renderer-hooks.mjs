// Repair the five insertions. Anchors verified first; nothing written unless every one is found.
import { readFileSync, writeFileSync } from 'node:fs'

const HOOK = '  const t = useTranslate()'

const repairs = [
  {
    file: 'src/renderer/src/command-palette.tsx',
    from: 'export function CommandPalette({ onRun }: { onRun: (id: ActionId) => void }) {null\n',
    to: 'export function CommandPalette({ onRun }: { onRun: (id: ActionId) => void }) {\n' + HOOK + '\n'
  },
  {
    file: 'src/renderer/src/peek.tsx',
    from: 'export function Peek({ target, capture }: PeekProps): React.ReactElement | null {null\n',
    to: 'export function Peek({ target, capture }: PeekProps): React.ReactElement | null {\n' + HOOK + '\n'
  },
  {
    file: 'src/renderer/src/pins.tsx',
    from: 'export function Pins(): ReactElement | null {null\n',
    to: 'export function Pins(): ReactElement | null {\n' + HOOK + '\n'
  },
  {
    // The hook landed inside the parameter list, where it is a syntax error. Put it in the body instead.
    file: 'src/renderer/src/context-menu.tsx',
    from: '  onClose: () => void  const t = useTranslate()\n',
    to: '  onClose: () => void\n'
  },
  {
    file: 'src/renderer/src/context-menu.tsx',
    from: '}): React.JSX.Element | null {\n',
    to: '}): React.JSX.Element | null {\n' + HOOK + '\n'
  },
  {
    // chrome.tsx: the TabRow hook landed, the Sidebar one never did. This file is CRLF, so the anchor is
    // the signature alone and the inserted line takes the file's own ending.
    file: 'src/renderer/src/chrome.tsx',
    from: 'export function Sidebar() {',
    to: 'export function Sidebar() {'
  }
]

const problems = []
const originals = new Map()
for (const repair of repairs) {
  if (!originals.has(repair.file)) originals.set(repair.file, readFileSync(repair.file, 'utf8'))
  const text = originals.get(repair.file)
  // Each repair is applied to the file's current intended state, so counts matter: the anchor must appear
  // exactly once, or the repair is ambiguous.
  const count = text.split(repair.from).length - 1
  if (count !== 1) problems.push(`${repair.file}: anchor appears ${count} times -> ${repair.from.slice(0, 50)}`)
}
if (problems.length > 0) {
  console.error('nothing written:\n  ' + problems.join('\n  '))
  process.exit(1)
}

for (const [file, text] of originals) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  let next = text
  for (const repair of repairs.filter((entry) => entry.file === file)) {
    const target = repair.file.endsWith('chrome.tsx') ? repair.to + eol + HOOK + eol : repair.to
    next = next.split(repair.from).join(target)
  }
  if (next === text) {
    console.error(`${file}: no change - refusing to report success`)
    process.exit(1)
  }
  writeFileSync(file, next)
  console.log('  repaired ' + file)
}
